import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { chromium, type BrowserContext, type Locator, type Page } from 'playwright-core';
import {
  isSensitiveField,
  needsClickConfirmation,
  needsSubmitConfirmation,
  voiceMayApprove,
  type FieldAttrs
} from './gate';

export interface ConfirmRequest {
  readonly message: string;
  /** Whether a spoken "yes" may approve. Cancel is always allowed by voice. */
  readonly voiceApproval: boolean;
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
  /** innerText of the surrounding dialog or form, which never contains field values. */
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
    throw new Error('Invalid URL: ' + url);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only http and https URLs are allowed. Got: ' + parsed.protocol);
  }
  return parsed;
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
  const host = new URL(facts.url).hostname.replace(/^www\./, '');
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
  if (sending && voiceMayApprove(label)) return 'Send this email to ' + target.recipients + '?';
  return 'Confirm click on "' + label + '"' + (sending ? ' to ' + target.recipients : '')
    + (target.host ? ' on ' + target.host : '') + '? This looks like a final action.';
}

/** A PNG of the element and its outline, at most 480×200 CSS pixels around its center. */
async function targetImage(page: Page, locator: Locator): Promise<string | undefined> {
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

/** Playwright Chrome session in Harvey's dedicated profile. */
export class HarveyBrowser {
  private context?: BrowserContext;
  private page?: Page;
  private readonly refs = new Map<string, string>();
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
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    return `Opened ${page.url()}`;
  }

  async snapshot(): Promise<PageSnapshot> {
    const page = await this.ensurePage();
    this.refs.clear();
    const raw = await page.evaluate(() => {
      const interactive = Array.from(
        document.querySelectorAll('a, button, input, textarea, select, [role="button"], [onclick]')
      );
      const elements = interactive.slice(0, 80).map((el, index) => {
        const html = el as HTMLElement;
        const tag = html.tagName.toLowerCase();
        const type = (html.getAttribute('type') ?? undefined) || undefined;
        const role = html.getAttribute('role')
          || (tag === 'a' ? 'link' : tag === 'button' ? 'button' : tag === 'input' ? 'textbox' : tag);
        const name = (
          html.getAttribute('aria-label')
          || (html as HTMLInputElement).value
          || html.textContent
          || html.getAttribute('placeholder')
          || html.getAttribute('name')
          || ''
        ).replace(/\s+/g, ' ').trim().slice(0, 120);
        return { index, role, name, tag, type };
      });
      const text = (document.body?.innerText ?? '').replace(/\s+/g, ' ').trim();
      return { title: document.title, url: location.href, elements, text };
    });

    const elements: SnapshotElement[] = raw.elements.map(item => {
      const ref = 'e' + item.index;
      this.refs.set(ref, `harvey-ref="${ref}"`);
      return { ref, role: item.role, name: item.name, tag: item.tag, type: item.type };
    });

    await page.evaluate(payload => {
      for (const item of payload) {
        const el = document.querySelectorAll('a, button, input, textarea, select, [role="button"], [onclick]')[item.index] as HTMLElement | undefined;
        if (el) el.setAttribute('harvey-ref', item.ref);
      }
    }, elements.map(el => ({ index: Number(el.ref.slice(1)), ref: el.ref })));

    return {
      title: raw.title,
      url: raw.url,
      elements,
      text: raw.text.slice(0, TEXT_LIMIT)
    };
  }

  async click(ref: string): Promise<string> {
    const page = await this.ensurePage();
    const handle = await this.resolve(page, ref);
    const label = await handle.evaluate(el => {
      const html = el as HTMLElement;
      return (
        html.getAttribute('aria-label')
        || html.textContent
        || (html as HTMLInputElement).value
        || html.getAttribute('name')
        || ''
      ).replace(/\s+/g, ' ').trim();
    });

    if (needsClickConfirmation(label)) {
      const ok = await this.confirmTarget(page, handle, target => ({
        message: clickQuestion(label, target),
        voiceApproval: voiceMayApprove(label)
      }));
      if (!ok) return 'Click cancelled by user: ' + label;
    }

    await handle.click();
    return 'Clicked ' + (label || ref);
  }

  async type(ref: string, text: string, submit = false): Promise<string> {
    const page = await this.ensurePage();
    const handle = await this.resolve(page, ref);
    const attrs = await handle.evaluate(el => {
      const html = el as HTMLInputElement;
      const label = html.labels?.[0]?.textContent ?? html.getAttribute('aria-label') ?? '';
      return {
        type: html.type || html.getAttribute('type') || '',
        name: html.name || '',
        id: html.id || '',
        autocomplete: html.autocomplete || html.getAttribute('autocomplete') || '',
        placeholder: html.placeholder || '',
        label: label.replace(/\s+/g, ' ').trim()
      } satisfies FieldAttrs;
    });

    if (isSensitiveField(attrs)) {
      throw new Error('Refusing to type into a sensitive field (' + (attrs.name || attrs.id || attrs.type || ref) + ').');
    }

    if (submit) {
      const formFields = await handle.evaluate(el => {
        const form = (el as HTMLElement).closest('form');
        if (!form) return [] as FieldAttrs[];
        return Array.from(form.querySelectorAll('input, textarea, select')).map(field => {
          const html = field as HTMLInputElement;
          const label = html.labels?.[0]?.textContent ?? html.getAttribute('aria-label') ?? '';
          return {
            type: html.type || html.getAttribute('type') || '',
            name: html.name || '',
            id: html.id || '',
            autocomplete: html.autocomplete || html.getAttribute('autocomplete') || '',
            placeholder: html.placeholder || '',
            label: label.replace(/\s+/g, ' ').trim()
          };
        });
      });
      if (needsSubmitConfirmation(formFields)) {
        const ok = await this.confirmTarget(page, handle, () => ({
          message: 'Confirm submitting a form that contains a sensitive field?',
          voiceApproval: false
        }));
        if (!ok) return 'Form submit cancelled by user.';
      }
    }

    await handle.fill(text);
    if (submit) await handle.press('Enter');
    return submit ? 'Typed and submitted into ' + ref : 'Typed into ' + ref;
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
    locator: Locator,
    ask: (target: TargetSummary) => Pick<ConfirmRequest, 'message' | 'voiceApproval'>
  ): Promise<boolean> {
    try {
      await locator.scrollIntoViewIfNeeded();
      const target = summarizeTarget(await this.markTarget(locator));
      const image = await targetImage(page, locator);
      return await this.confirm({ ...ask(target), place: target.place, context: target.context, image });
    } finally {
      await this.clearTarget();
    }
  }

  /** Outlines the element (inline styles set from script, which page CSPs allow) and reads its dialog or form. */
  private markTarget(locator: Locator): Promise<TargetFacts> {
    return locator.evaluate((el, { outline, recipientField }) => {
      const html = el as HTMLElement;
      const saved = outline.map(([name]) => [html.style.getPropertyValue(name), html.style.getPropertyPriority(name)]);
      html.setAttribute('harvey-target', JSON.stringify(saved));
      for (const [name, value] of outline) html.style.setProperty(name, value, 'important');

      const box = html.closest<HTMLElement>('dialog, [role="dialog"], [role="alertdialog"], [aria-modal="true"]')
        ?? html.closest('form');
      const recipient = new RegExp(recipientField, 'i');
      const fields = Array.from(box?.querySelectorAll('input, textarea, select') ?? []).slice(0, 50).map(field => {
        const input = field as HTMLInputElement;
        const label = (input.labels?.[0]?.textContent ?? input.getAttribute('aria-label') ?? '').replace(/\s+/g, ' ').trim();
        const named = [input.name, input.id, label, input.placeholder].some(text => text && recipient.test(text));
        return {
          type: input.type || input.getAttribute('type') || '',
          name: input.name || '',
          id: input.id || '',
          autocomplete: input.autocomplete || input.getAttribute('autocomplete') || '',
          placeholder: input.placeholder || '',
          label,
          value: named && input.type !== 'password' ? input.value.slice(0, 500) : ''
        };
      });
      const chips = Array.from(box?.querySelectorAll('[email], [data-hovercard-id]') ?? []).slice(0, 50)
        .map(chip => chip.getAttribute('email') || chip.getAttribute('data-hovercard-id') || '');
      return { url: location.href, title: document.title, text: (box?.innerText ?? '').slice(0, 2000), fields, chips };
    }, { outline: OUTLINE, recipientField: RECIPIENT_FIELD.source });
  }

  private async ensurePage(): Promise<Page> {
    if (this.page && !this.page.isClosed()) return this.page;
    mkdirSync(this.userDataDir, { recursive: true });
    this.context = await chromium.launchPersistentContext(this.userDataDir, {
      channel: 'chrome',
      headless: this.headless,
      args: ['--disable-blink-features=AutomationControlled']
    });
    this.page = this.context.pages()[0] ?? await this.context.newPage();
    return this.page;
  }

  private async resolve(page: Page, ref: string) {
    if (!this.refs.has(ref)) {
      // Snapshot may be stale after navigation; refresh once.
      await this.snapshot();
    }
    if (!this.refs.has(ref)) throw new Error('Unknown element ref: ' + ref + '. Call browser_snapshot first.');
    const locator = page.locator('[harvey-ref="' + ref + '"]');
    const count = await locator.count();
    if (count !== 1) throw new Error('Element ref ' + ref + ' matched ' + count + ' nodes.');
    return locator;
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
  lines.push('Text: ' + snapshot.text);
  return lines.join('\n');
}
