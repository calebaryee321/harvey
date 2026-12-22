import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { chromium, type BrowserContext, type ElementHandle, type Page } from 'playwright-core';
import {
  isSensitiveField,
  needsClickConfirmation,
  needsSubmitConfirmation,
  type FieldAttrs
} from './gate';

export interface ConfirmRequest {
  readonly message: string;
  /** Whether a spoken "yes" may approve. Cancel is always allowed by voice. */
  readonly voiceApproval: boolean;
  /** Exact bounded text proposed for release to Grok Build. */
  readonly sharePreview?: string;
  /** Where it happens: host and page title, or app and window title. */
  readonly place?: string;
  /** What is acted on, in a few words. Never field values. */
  readonly context?: string;
  /** PNG data URL of the outlined element. */
  readonly image?: string;
  /** run_command only: the exact command, shown in full with Allow and Deny. `message` is the reason. */
  readonly command?: { readonly text: string; readonly risky: boolean; readonly credentials: boolean };
  /** An unanswered request counts as declined after this many milliseconds. */
  readonly timeoutMs?: number;
}

export type ConfirmFn = (request: ConfirmRequest) => Promise<boolean>;

/** Queues confirmations, so tool calls made in parallel get one card at a time. */
export function oneAtATime(confirm: ConfirmFn): ConfirmFn {
  let previous: Promise<unknown> = Promise.resolve();
  return request => {
    const answer = previous.then(() => confirm(request));
    previous = answer.catch(() => undefined);
    return answer;
  };
}

export interface BrowserOptions {
  readonly userDataDir?: string;
  readonly headless?: boolean;
  readonly confirm?: ConfirmFn;
}

export interface SnapshotElement {
  readonly ref: string;
  readonly role: string;
  readonly name: string;
  readonly tag: string;
  readonly type?: string;
}

export interface PageSnapshot {
  readonly title: string;
  readonly url: string;
  readonly elements: SnapshotElement[];
  readonly text: string;
}

/** What the page reports about the element a confirmation is for. */
export interface TargetFacts {
  readonly url: string;
  readonly title: string;
  /** Local confirmation context. Never returned in a tool result. */
  readonly text: string;
  /** Fields of that dialog or form; the page sends values only for To, Cc, Bcc and recipient fields. */
  readonly fields: readonly (FieldAttrs & { readonly value: string })[];
  /** Addresses on recipient chips (Gmail's email and data-hovercard-id attributes). */
  readonly chips: readonly string[];
}

export interface TargetSummary {
  readonly host: string;
  readonly place: string;
  /** For example "a@example.com and b@example.com", or "" when there are none. */
  readonly recipients: string;
  readonly context: string;
}

const DEFAULT_PROFILE = join(homedir(), 'Library', 'Application Support', 'Harvey', 'browser');
const TEXT_LIMIT = 4000;
const PLACE_LIMIT = 90;
const CONTEXT_LIMIT = 200;
const RECIPIENTS_SHOWN = 3;
const EMAIL = /[a-z0-9._%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}/gi;
const RECIPIENT_FIELD = /^(?:to|cc|bcc)\b|\brecipients?\b/i;
/** Card, account, phone and ID numbers shown as text. */
const LONG_NUMBER = /\d(?:[ -]?\d){5,}/g;
/** Amber like the Confirm card, with a dark ring so it shows on light and dark pages. */
const OUTLINE: readonly (readonly [string, string])[] = [
  ['outline', '3px solid #ffb340'],
  ['outline-offset', '3px'],
  ['box-shadow', '0 0 0 9px rgba(20, 24, 56, 0.6)']
];
/** Room for the outline around the element; larger elements are cropped around their center. */
const IMAGE_PAD = 16;
const IMAGE_MAX_WIDTH = 480;
const IMAGE_MAX_HEIGHT = 200;
const SCREENSHOT_TIMEOUT_MS = 5000;

function defaultConfirm(): ConfirmFn {
  return async () => {
    throw new Error('Confirmation required, but no confirm handler is configured.');
  };
}

function httpOnly(url: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error('Invalid URL.');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only http and https URLs are allowed. Got: ' + parsed.protocol);
  }
  return parsed;
}

function publicUrl(url: string): string {
  const parsed = URL.parse(url);
  return parsed && /^https?:$/.test(parsed.protocol) ? parsed.origin + parsed.pathname : '';
}

/** URLs can also appear in window titles, labels and visible text. */
export function stripUrlDetails(text: string): string {
  return text.replace(/https?:\/\/[^\s<>"']+/gi, publicUrl);
}

export async function shareSnapshotText(confirm: ConfirmFn, place: string, text: string): Promise<string> {
  const sharePreview = stripUrlDetails(text).trim().slice(0, TEXT_LIMIT);
  if (!sharePreview) return '';
  const ok = await confirm({
    message: 'Share this text with Grok Build?',
    place,
    sharePreview,
    voiceApproval: false,
    timeoutMs: 120_000
  });
  return ok ? sharePreview : '';
}

function clip(text: string, limit: number): string {
  return text.length > limit ? text.slice(0, limit - 1).trimEnd() + '…' : text;
}

function listRecipients(addresses: readonly string[]): string {
  const shown = addresses.slice(0, RECIPIENTS_SHOWN);
  const more = addresses.length - shown.length;
  if (more > 0) return shown.join(', ') + ' and ' + more + ' more';
  return shown.length > 1 ? shown.slice(0, -1).join(', ') + ' and ' + shown[shown.length - 1] : shown.join('');
}

/** Card text for a confirmation: where, who it goes to, and the visible text around the element. */
export function summarizeTarget(facts: TargetFacts): TargetSummary {
  const host = new URL(facts.url).host.replace(/^www\./, '');
  const title = facts.title.replace(/\s+/g, ' ').trim();
  const recipientValues = facts.fields
    .filter(field => !isSensitiveField(field))
    .filter(field => [field.name, field.id, field.label, field.placeholder].some(text => text && RECIPIENT_FIELD.test(text)))
    .map(field => field.value);
  const addresses = new Map<string, string>();
  for (const source of [...facts.chips, ...recipientValues]) {
    for (const address of source.match(EMAIL) ?? []) {
      if (!addresses.has(address.toLowerCase())) addresses.set(address.toLowerCase(), address);
    }
  }
  const lines = facts.text.split('\n').map(line => line.replace(/\s+/g, ' ').trim()).filter(Boolean);
  return {
    host,
    place: clip([host, title].filter(Boolean).join(' · '), PLACE_LIMIT),
    recipients: listRecipients([...addresses.values()]),
    context: clip(lines.join(' · ').replace(LONG_NUMBER, '•••'), CONTEXT_LIMIT)
  };
}

/** The confirmation question, also spoken. A plain Send names who the email goes to; anything else says where. */
export function clickQuestion(label: string, target: TargetSummary): string {
  const sending = /\bsend\b/i.test(label) && target.recipients !== '';
  if (sending && /^send(?:\s+(?:email|message))?(?:\s*\([^)]*enter\))?$/i.test(label.replace(/[\u202a-\u202e]/g, '').trim())) {
    return 'Send this email to ' + target.recipients + '?';
  }
  return 'Confirm click on "' + label + '"' + (sending ? ' to ' + target.recipients : '')
    + (target.host ? ' on ' + target.host : '') + '? This looks like a final action.';
}

/** A PNG of the element and its outline, at most 480×200 CSS pixels around its center. */
async function targetImage(page: Page, locator: ElementHandle): Promise<string | undefined> {
  const box = await locator.boundingBox();
  if (!box || box.width < 1 || box.height < 1) return undefined;
  const view = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
  const width = Math.min(box.width + 2 * IMAGE_PAD, IMAGE_MAX_WIDTH, view.width);
  const height = Math.min(box.height + 2 * IMAGE_PAD, IMAGE_MAX_HEIGHT, view.height);
  const x = Math.max(0, Math.min(box.x + (box.width - width) / 2, view.width - width));
  const y = Math.max(0, Math.min(box.y + (box.height - height) / 2, view.height - height));
  const png = await page.screenshot({ clip: { x, y, width, height }, scale: 'css', timeout: SCREENSHOT_TIMEOUT_MS });
  return 'data:image/png;base64,' + png.toString('base64');
}

/** Local only: pin the actual node, target, form destination, recipient fields and chips across approval. */
function readTarget(handle: ElementHandle) {
  return handle.evaluate((el, recipientPattern) => {
    const html = el as HTMLInputElement;
    const form = html.form ?? html.closest('form');
    const box = html.closest<HTMLElement>('dialog, [role="dialog"], [role="alertdialog"], [aria-modal="true"]')
      ?? form ?? html.closest<HTMLElement>('[role="form"]');
    const scope = box ?? html.parentElement ?? html;
    const recipient = new RegExp(recipientPattern, 'i');
    function attributes(input: HTMLInputElement) {
      return {
        type: input.type || '',
        name: input.name || '',
        id: input.id,
        autocomplete: input.autocomplete || '',
        placeholder: input.placeholder || '',
        label: [input.getAttribute('aria-label'), input.labels?.[0]?.innerText].filter(Boolean).join(' ').trim()
      };
    }
    function labels(control: HTMLInputElement) {
      const caption = control.tagName === 'INPUT' && /^(submit|button|reset)$/.test(control.type)
        ? control.value : control.matches('textarea, select, [contenteditable]') ? '' : control.innerText;
      return [control.getAttribute('aria-label'), caption, control.alt, control.title, control.name]
        .filter((s): s is string => !!s).map(s => s.replace(/\s+/g, ' ').trim());
    }
    const controls = new Set<Element>(scope.querySelectorAll('input, textarea, select, [contenteditable]'));
    for (const item of form?.elements ?? []) {
      if (item.matches('input, textarea, select')) controls.add(item);
    }
    if (html.matches('input, textarea, select, [contenteditable]')) controls.add(html);
    let recipientIndex = -1;
    const fields = Array.from(controls, (control, index) => {
      const input = control as HTMLInputElement;
      const field = attributes(input);
      const named = field.type !== 'password' && [field.name, field.id, field.label, field.placeholder].some(s => recipient.test(s));
      if (named && control === html) recipientIndex = index;
      return { ...field, value: named ? input.value ?? input.innerText : '' };
    });
    const chips = Array.from(scope.querySelectorAll('[email], [data-hovercard-id]'),
      chip => chip.getAttribute('email') || chip.getAttribute('data-hovercard-id') || '');
    const submit = !!form && /^(submit|image)$/.test(html.type);
    const button = submit ? html : Array.from(form?.elements ?? [])
      .find(control => /^(submit|image)$/.test((control as HTMLInputElement).type)) as HTMLInputElement | undefined;
    const actions = [...new Set(labels(button ?? html))];
    const inputs = fields.filter(field => !/^(hidden|submit|image|button|reset)$/.test(field.type));
    const search = inputs.length === 1 && (inputs[0].type === 'search'
      || /^(q|search|query)$/i.test(inputs[0].name) || /^search\b/i.test(inputs[0].label)
      || !!html.closest('[role="search"]'));
    return {
      connected: html.isConnected,
      ref: html.getAttribute('harvey-ref'),
      url: location.href,
      title: document.title,
      role: html.getAttribute('role'),
      field: attributes(html),
      labels: labels(html),
      submit,
      search,
      action: actions.join(' '),
      destination: html.getAttribute('href') ?? button?.getAttribute('formaction') ?? form?.action,
      recipientIndex,
      fields,
      chips,
      text: (box?.innerText ?? '').slice(0, 2000)
    };
  }, RECIPIENT_FIELD.source);
}

/** Playwright Chrome session in Harvey's dedicated profile. */
export class HarveyBrowser {
  private context?: BrowserContext;
  private page?: Page;
  private readonly refs = new Map<string, string>();
  private nextRef = 0;
  private readonly userDataDir: string;
  private readonly headless: boolean;
  private readonly confirm: ConfirmFn;

  constructor(options: BrowserOptions = {}) {
    this.userDataDir = options.userDataDir ?? DEFAULT_PROFILE;
    this.headless = options.headless ?? false;
    this.confirm = options.confirm ?? defaultConfirm();
  }

  async open(url: string): Promise<string> {
    httpOnly(url);
    const page = await this.ensurePage();
    this.refs.clear();
    try {
      await page.goto(url, { waitUntil: 'domcontentloaded' });
    } catch (error) {
      // Playwright navigation errors include the full URL, including draft contents.
      if (!(error instanceof Error)) throw error;
      throw new Error('Cannot open ' + publicUrl(url) + '. ' + (error.message.match(/net::ERR_\w+/)?.[0] ?? 'Check the address and connection.'));
    }
    return `Opened ${publicUrl(page.url())}`;
  }

  async snapshot(includeText = false): Promise<PageSnapshot> {
    const page = await this.ensurePage();
    const raw = await page.evaluate(({ start, includeText, limit }) => {
      const editable = 'input, textarea, select, [contenteditable], [role="textbox"], [role="searchbox"], [role="combobox"]';
      const hidden = '[hidden], [aria-hidden="true"], [inert], input[type="hidden"]';
      const visible = (el: Element) => !el.closest(hidden) && el.checkVisibility({ checkVisibilityCSS: true, checkOpacity: true });
      // Never use body.innerText or field textContent: both can include an editor's contents.
      function visibleText(root: Element, max: number): string {
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        let text = '';
        for (let node = walker.nextNode(); node && text.length < max; node = walker.nextNode()) {
          const parent = node.parentElement;
          if (!parent || parent.closest(editable) || !visible(parent)) continue;
          text += ' ' + (node.nodeValue ?? '').replace(/\s+/g, ' ').trim();
        }
        return text.trim().slice(0, max);
      }
      const interactive = document.querySelectorAll<HTMLElement>(`a, button, ${editable}, [role="button"], [onclick]`);
      const elements: SnapshotElement[] = [];
      for (const html of interactive) {
        if (!visible(html) || html.parentElement?.closest(editable)) continue;
        const tag = html.tagName.toLowerCase();
        const type = tag === 'input' || tag === 'button' ? (html as HTMLInputElement).type : undefined;
        const role = html.getAttribute('role')
          || (tag === 'a' ? 'link' : tag === 'button' ? 'button' : tag === 'input' ? 'textbox' : tag);
        const label = (html as HTMLInputElement).labels?.[0];
        const name = (
          html.getAttribute('aria-label')
          || (label && visibleText(label, 120))
          || (tag === 'input' && /^(submit|reset|button)$/.test(type ?? '') && (html as HTMLInputElement).value)
          || (!html.matches(editable) && visibleText(html, 120))
          || html.getAttribute('alt')
          || html.getAttribute('placeholder')
          || html.getAttribute('name')
          || ''
        ).replace(/\s+/g, ' ').trim().slice(0, 120);
        const ref = 'e' + (start + elements.length);
        html.setAttribute('harvey-ref', ref);
        elements.push({ ref, role, name, tag, type });
        if (elements.length === 80) break;
      }
      const text = includeText && document.body ? visibleText(document.body, limit) : '';
      return { title: document.title, url: location.href, elements, text };
    }, { start: this.nextRef, includeText, limit: TEXT_LIMIT });
    this.nextRef += raw.elements.length;
    this.refs.clear();
    const elements = raw.elements.map(item => {
      const name = stripUrlDetails(item.name);
      this.refs.set(item.ref, name);
      return { ...item, name };
    });
    const title = clip(stripUrlDetails(raw.title), PLACE_LIMIT);
    const url = publicUrl(raw.url);
    const text = includeText ? await shareSnapshotText(this.confirm, url + ' · ' + title, raw.text) : '';
    return { title, url, elements, text };
  }

  async click(ref: string): Promise<string> {
    const page = await this.ensurePage();
    const name = this.refs.get(ref) || ref;
    const handle = await this.resolve(page, ref);
    try {
      const facts = await readTarget(handle);
      const label = facts.labels.find(needsClickConfirmation);
      if (label || (facts.submit && needsSubmitConfirmation(facts.fields, facts.action, facts.search))) {
        const ok = await this.confirmTarget(page, handle, facts, clickQuestion(label || name, summarizeTarget(facts)));
        if (!ok) return 'Click cancelled: declined or target changed.';
      }
      await handle.click();
      return 'Clicked ' + name;
    } finally {
      await handle.dispose();
    }
  }

  async type(ref: string, text: string, submit = false): Promise<string> {
    const page = await this.ensurePage();
    const handle = await this.resolve(page, ref);
    try {
      const facts = await readTarget(handle);
      if (isSensitiveField(facts.field)) throw new Error('Refusing to type into a sensitive field (' + ref + ').');
      const expected = facts.fields.map((field, index) =>
        index === facts.recipientIndex ? { ...field, value: text } : field);
      if (submit && needsSubmitConfirmation(facts.fields, facts.action, facts.search)) {
        const target = summarizeTarget({ ...facts, fields: expected });
        const message = 'Submit ' + (facts.action || this.refs.get(ref) || ref)
          + (target.recipients ? ' to ' + target.recipients : '') + ' on ' + target.host + '?';
        const ok = await this.confirmTarget(page, handle, facts, message);
        if (!ok) return 'Form submit cancelled: declined or target changed.';
      }
      await handle.fill(text);
      if (submit) {
        // A site can change the form in response to typing. Never send Enter to a different action.
        const after = await readTarget(handle);
        if (!after.connected || !isDeepStrictEqual(after, { ...facts, fields: expected, text: after.text })) {
          return 'Form submit cancelled: target changed after typing.';
        }
        await handle.press('Enter');
      }
      return submit ? 'Typed and submitted into ' + ref : 'Typed into ' + ref;
    } finally {
      await handle.dispose();
    }
  }

  /** Removes the confirmation outline from the page. Stop calls this too. */
  async clearTarget(): Promise<void> {
    const page = this.page;
    if (!page || page.isClosed()) return;
    await page.evaluate(outline => {
      for (const el of Array.from(document.querySelectorAll<HTMLElement>('[harvey-target]'))) {
        const saved = JSON.parse(el.getAttribute('harvey-target') ?? '[]') as [string, string][];
        outline.forEach(([name], index) => {
          const [value, priority] = saved[index] ?? ['', ''];
          if (value) el.style.setProperty(name, value, priority);
          else el.style.removeProperty(name);
        });
        el.removeAttribute('harvey-target');
      }
    }, OUTLINE);
  }

  async close(): Promise<void> {
    const context = this.context;
    this.page = undefined;
    this.context = undefined;
    this.refs.clear();
    if (context) await context.close();
  }

  /** Asks with the element outlined on the page and pictured in the card; the outline goes with the decision. */
  private async confirmTarget(
    page: Page,
    handle: ElementHandle,
    facts: TargetFacts,
    message: string
  ): Promise<boolean> {
    try {
      await handle.scrollIntoViewIfNeeded();
      await handle.evaluate((el, outline) => {
        const html = el as HTMLElement;
        const saved = outline.map(([name]) => [html.style.getPropertyValue(name), html.style.getPropertyPriority(name)]);
        html.setAttribute('harvey-target', JSON.stringify(saved));
        for (const [name, value] of outline) html.style.setProperty(name, value, 'important');
      }, OUTLINE);
      const target = summarizeTarget(facts);
      const image = await targetImage(page, handle);
      if (!await this.confirm({ message, voiceApproval: false, place: target.place, context: target.context, image })) return false;
    } finally {
      await this.clearTarget();
    }
    if (page.isClosed() || page.url() !== facts.url) return false;
    try {
      const current = await readTarget(handle);
      return current.connected && isDeepStrictEqual(current, facts);
    } catch (error) {
      // A reload can invalidate the handle without changing the URL.
      if (error instanceof Error && /execution context was destroyed|cannot find context|different document/i.test(error.message)) {
        return false;
      }
      throw error;
    }
  }

  private async ensurePage(): Promise<Page> {
    if (this.page && !this.page.isClosed()) return this.page;
    mkdirSync(this.userDataDir, { recursive: true });
    this.context = await chromium.launchPersistentContext(this.userDataDir, {
      channel: 'chrome',
      headless: this.headless,
      // Let Chrome use macOS Keychain for Harvey's own profile.
      ignoreDefaultArgs: process.platform === 'darwin' ? ['--use-mock-keychain', '--password-store=basic'] : [],
      args: ['--disable-blink-features=AutomationControlled']
    });
    this.page = this.context.pages()[0] ?? await this.context.newPage();
    return this.page;
  }

  private async resolve(page: Page, ref: string) {
    if (!this.refs.has(ref)) throw new Error('Unknown element ref: ' + ref + '. Call browser_snapshot first.');
    const locator = page.locator('[harvey-ref="' + ref + '"]');
    const count = await locator.count();
    if (count !== 1) throw new Error('Element ref ' + ref + ' matched ' + count + ' nodes.');
    // A locator would silently retarget a replacement element while the approval card is open.
    return locator.elementHandle();
  }
}

export function formatSnapshot(snapshot: PageSnapshot): string {
  const lines = [
    'Title: ' + snapshot.title,
    'URL: ' + snapshot.url,
    'Elements:'
  ];
  for (const el of snapshot.elements) {
    lines.push('- [' + el.ref + '] ' + el.role + ' "' + el.name + '"' + (el.type ? ' type=' + el.type : ''));
  }
  if (snapshot.text) lines.push('Text: ' + snapshot.text);
  return lines.join('\n');
}
