import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { chromium, type BrowserContext, type Page } from 'playwright-core';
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
}

export type ConfirmFn = (request: ConfirmRequest) => Promise<boolean>;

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

const DEFAULT_PROFILE = join(homedir(), 'Library', 'Application Support', 'Harvey', 'browser');
const TEXT_LIMIT = 4000;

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
      const ok = await this.confirm({
        message: 'Confirm click on "' + label + '"? This looks like a final action.',
        voiceApproval: voiceMayApprove(label)
      });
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
        const ok = await this.confirm({
          message: 'Confirm submitting a form that contains a sensitive field?',
          voiceApproval: false
        });
        if (!ok) return 'Form submit cancelled by user.';
      }
    }

    await handle.fill(text);
    if (submit) await handle.press('Enter');
    return submit ? 'Typed and submitted into ' + ref : 'Typed into ' + ref;
  }

  async close(): Promise<void> {
    const context = this.context;
    this.page = undefined;
    this.context = undefined;
    this.refs.clear();
    if (context) await context.close();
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
