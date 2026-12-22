import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { shareSnapshotText, stripUrlDetails, type ConfirmFn } from './browser';
import { isSensitiveField, needsClickConfirmation, needsSubmitConfirmation } from './gate';

/** Built from native/apps.swift by `npm run build`. */
export const APPS_HELPER = join(__dirname, '..', 'harvey-apps');
/** native/apps.swift holds the same list with bundle identifiers and refuses anything else. */
export const ALLOWED_APPS = ['JW Library', 'Music', 'Finder'] as const;
export const APP_KEYS = ['space', 'escape'] as const;
const REBUILD = 'Run npm run build in the HARVEY folder, then restart Harvey.';
/** Covers a cold app launch; the helper waits up to 10 s for a window. */
const HELPER_TIMEOUT_MS = 20_000;

export interface AppElement {
  readonly ref: string;
  readonly role: string;
  readonly label: string;
  readonly value?: string;
  readonly enabled: boolean;
}

export interface AppSnapshot {
  readonly app: string;
  readonly window: string;
  readonly elements: readonly AppElement[];
  readonly text: string;
}

/** What the helper needs to find an element again and check it is still the same one. */
interface Target {
  readonly app: string;
  readonly window: string;
  readonly path: readonly number[];
  readonly role: string;
  readonly label: string;
  readonly defaultButton?: string;
}

/** Runs the helper with one JSON request and returns its stdout, also for error replies (exit status 1). */
export type RunHelper = (request: string) => Promise<string>;

export function helperRunner(path: string = APPS_HELPER): RunHelper {
  return request => new Promise((resolve, reject) => {
    execFile(path, [request], { timeout: HELPER_TIMEOUT_MS }, (error, stdout) => {
      if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT') {
        reject(new Error('The app control helper is missing. ' + REBUILD));
      } else if (error?.killed) {
        reject(new Error('The app did not respond in time. Call app_snapshot again.'));
      } else {
        resolve(stdout);
      }
    });
  });
}

function parseReply(stdout: string): Record<string, unknown> {
  let value: unknown;
  try {
    value = JSON.parse(stdout);
  } catch {
    throw new Error('The app control helper sent unexpected output. ' + REBUILD);
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('The app control helper sent unexpected output. ' + REBUILD);
  }
  const reply = value as Record<string, unknown>;
  if (typeof reply.error === 'string') throw new Error(reply.error);
  return reply;
}

function parseElement(value: unknown): Omit<Target, 'app' | 'window'> & { enabled: boolean } {
  const item = (value ?? {}) as Record<string, unknown>;
  const path = item.path;
  if (
    !Array.isArray(path) || !path.every(step => Number.isInteger(step) && step >= 0)
    || typeof item.role !== 'string' || typeof item.label !== 'string' || typeof item.enabled !== 'boolean'
  ) {
    throw new Error('The app control helper sent unexpected output. ' + REBUILD);
  }
  return { path, role: item.role, label: item.label, enabled: item.enabled };
}

/** Matches an app name case-insensitively against the allowlist. */
export function allowedApp(name: string): string {
  const match = ALLOWED_APPS.find(app => app.toLowerCase() === name.trim().toLowerCase());
  if (!match) {
    throw new Error('Harvey may only control ' + ALLOWED_APPS.join(', ') + '. Use open_app to just open ' + name.trim() + '.');
  }
  return match;
}

/** Allowlisted Mac apps through native/apps.swift: snapshot with refs, press, type, key. */
export class HarveyApps {
  private readonly refs = new Map<string, Target>();

  constructor(private readonly confirm: ConfirmFn, private readonly run: RunHelper = helperRunner()) {}

  async snapshot(app: string, includeText = false): Promise<AppSnapshot> {
    const name = allowedApp(app);
    const reply = parseReply(await this.run(JSON.stringify({ command: 'snapshot', app: name, includeText })));
    if (typeof reply.window !== 'string' || typeof reply.text !== 'string' || !Array.isArray(reply.elements)
      || (reply.defaultButton !== undefined && typeof reply.defaultButton !== 'string')) {
      throw new Error('The app control helper sent unexpected output. ' + REBUILD);
    }
    const { window, defaultButton } = reply;
    const parsed = reply.elements.map(parseElement);
    this.refs.clear();
    const elements = parsed.map((item, index) => {
      const ref = 'a' + (index + 1);
      this.refs.set(ref, { app: name, window, path: item.path, role: item.role, label: item.label, defaultButton });
      return { ref, role: item.role, label: stripUrlDetails(item.label), enabled: item.enabled };
    });
    const text = includeText ? await shareSnapshotText(this.confirm, place(name, window), reply.text) : '';
    return { app: name, window: stripUrlDetails(window), elements, text };
  }

  async press(ref: string): Promise<string> {
    const target = this.target(ref);
    const name = stripUrlDetails(target.label) || ref;
    if (needsClickConfirmation(target.label)) {
      const ok = await this.confirm({
        message: 'Confirm pressing "' + target.label + '" in ' + target.app + '? This looks like a final action.',
        voiceApproval: false,
        place: place(target.app, target.window),
        context: target.role.replace(/^AX/, '') + ' “' + target.label + '”'
      });
      if (!ok) return 'Press cancelled by user: ' + name;
      if (this.refs.get(ref) !== target) return 'Press cancelled: app snapshot changed.';
    }
    parseReply(await this.run(JSON.stringify({ command: 'press', ...target })));
    return 'Pressed ' + name + ' in ' + target.app;
  }

  async type(ref: string, text: string, submit = false): Promise<string> {
    const target = this.target(ref);
    const name = stripUrlDetails(target.label) || ref;
    if (target.role === 'AXSecureTextField' || isSensitiveField({ label: target.label })) {
      throw new Error('Refusing to type into a sensitive field (' + name + ').');
    }
    if (submit && needsSubmitConfirmation([], target.defaultButton || target.label, /^search\b/i.test(target.label))) {
      const ok = await this.confirm({
        message: 'Submit "' + name + '" in ' + target.app + '?',
        voiceApproval: false,
        place: place(target.app, target.window),
        context: target.defaultButton ? 'Default button: ' + target.defaultButton : 'Press Enter in “' + name + '”'
      });
      if (!ok) return 'Submit cancelled by user.';
      if (this.refs.get(ref) !== target) return 'Submit cancelled: app snapshot changed.';
    }
    parseReply(await this.run(JSON.stringify({ command: 'type', ...target, text, submit })));
    return (submit ? 'Typed and submitted into ' : 'Typed into ') + name + ' in ' + target.app;
  }

  /** Space plays or pauses; Escape closes a player. The helper refuses Space while a button or field has focus. */
  async key(app: string, key: string): Promise<string> {
    const name = allowedApp(app);
    if (!(APP_KEYS as readonly string[]).includes(key)) throw new Error('app_key only sends ' + APP_KEYS.join(' or ') + '.');
    parseReply(await this.run(JSON.stringify({ command: 'key', app: name, key })));
    return 'Sent ' + key + ' to ' + name;
  }

  private target(ref: string): Target {
    const target = this.refs.get(ref);
    if (!target) throw new Error('Unknown app ref: ' + ref + '. Call app_snapshot first.');
    return target;
  }
}

function place(app: string, window: string): string {
  return window && window !== app ? app + ' · ' + stripUrlDetails(window) : app;
}

export function formatAppSnapshot(snapshot: AppSnapshot): string {
  const lines = ['App: ' + snapshot.app, 'Window: ' + snapshot.window, 'Elements:'];
  for (const el of snapshot.elements) {
    lines.push(
      '- [' + el.ref + '] ' + el.role.replace(/^AX/, '') + ' "' + el.label + '"'
      + (el.enabled ? '' : ' disabled')
    );
  }
  if (snapshot.text) lines.push('Text: ' + snapshot.text);
  return lines.join('\n');
}
