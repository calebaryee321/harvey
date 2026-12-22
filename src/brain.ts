import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { SDKJsonValue } from '@cursor/sdk';

/** Built from native/brain.swift by `npm run build`. */
export const BRAIN_HELPER = join(__dirname, '..', 'harvey-brain');
const REBUILD = 'Run npm run build in the HARVEY folder, then restart Harvey.';
const STOPPED = 'The on-device model helper stopped, so Harvey used Grok Build and restarts the helper on the next request. If this keeps happening: ' + REBUILD;
/** The helper ends each request after 8 s itself; this only catches a hung helper. */
const HUNG_MS = 15_000;
const NOTES: Record<string, string> = {
  timeout: 'on-device model timed out',
  context: 'on-device chat was full, so it starts fresh',
  failed: 'on-device model error'
};
const REFUSAL = /\b(?:i\s+can(?:not|['’]t)|i(?:['’]m|\s+am)\s+(?:sorry|unable|not\s+able)|i\s+(?:do\s+not|don['’]t)\s+have|unable\s+to|unfortunately|as\s+an\s+ai)\b/i;
const BARE_DOMAIN = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}(?::\d+)?(?:[/?#]\S*)?$/i;
/** Work no local tool can do. The on-device model sometimes claims it anyway, e.g. "opened Gmail and composed an email". */
const CLAIMS_AGENT_WORK = /\b(?:sent|emailed|messaged|composed|drafted|wrote|typed|filled|clicked|submitted|ordered|bought|purchased|booked|deleted|posted|replied|searched|played|playing|paused)\b/i;
/** Media control needs Grok Build's app tools. Asked to pause, the on-device model opens an app or changes the volume. */
const MEDIA_REQUEST = /\b(?:play|pause|resume|unpause|watch|listen)\b/i;
/** Commands need Grok Build's run_command. Asked to check storage in the command line, the on-device model sometimes only opens Terminal. */
const TERMINAL_REQUEST = /\b(?:command\s+line|terminal|shell|run\s+(?:a\s+)?commands?)\b/i;
/** Claims that need a tool call behind them. */
const CLAIMS_ACTION = /\b(?:opened|launched|started|set|muted|unmuted|turned|increased|decreased|lowered|raised|changed)\b/i;

/** The only tools the on-device model gets. None of them can reach a confirmation-gated action. */
export const LOCAL_TOOLS = ['open_app', 'set_volume', 'browser_open'] as const;
export type LocalToolName = (typeof LOCAL_TOOLS)[number];
export type ToolArgs = Record<string, SDKJsonValue>;
export type RunTool = (name: LocalToolName, args: ToolArgs) => Promise<string>;
export type StartHelper = (path: string) => ChildProcess;

export type LocalOutcome =
  | { readonly kind: 'reply'; readonly text: string }
  /** Grok Build takes the original request; `note` says why when the on-device model failed. */
  | { readonly kind: 'escalate'; readonly note?: string }
  | { readonly kind: 'stopped' };

type BrainEvent =
  | { readonly type: 'ready'; readonly available: boolean; readonly message: string }
  | { readonly type: 'tool'; readonly id: number; readonly call: string; readonly name: string; readonly args: ToolArgs }
  | { readonly type: 'reply'; readonly id: number; readonly text: string }
  | { readonly type: 'handoff'; readonly id: number }
  | { readonly type: 'error'; readonly id: number; readonly kind: string; readonly message: string };

type ToolEvent = Extract<BrainEvent, { type: 'tool' }>;

type Ending =
  | { readonly kind: 'reply'; readonly text: string }
  | { readonly kind: 'handoff' }
  | { readonly kind: 'failed'; readonly note: string };

interface Pending {
  readonly id: number;
  readonly runTool: RunTool;
  readonly resolve: (outcome: LocalOutcome) => void;
  readonly timer: NodeJS.Timeout;
  tools: Promise<void>;
  /** Result of the last tool that succeeded: the action already happened. */
  done?: string;
}

export function parseBrainLine(line: string): BrainEvent | null {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return null;
  }
  if (!value || typeof value !== 'object') return null;
  const event = value as Record<string, unknown>;
  const str = (key: string) => (typeof event[key] === 'string' ? event[key] as string : undefined);
  if (event.type === 'ready') {
    return typeof event.available === 'boolean' ? { type: 'ready', available: event.available, message: str('message') ?? '' } : null;
  }
  const id = event.id;
  if (typeof id !== 'number') return null;
  switch (event.type) {
    case 'tool': {
      const call = str('call');
      const name = str('name');
      const args = event.args;
      if (!call || !name || !args || typeof args !== 'object' || Array.isArray(args)) return null;
      return { type: 'tool', id, call, name, args: args as ToolArgs };
    }
    case 'reply': {
      const text = str('text');
      return text === undefined ? null : { type: 'reply', id, text };
    }
    case 'handoff':
      return { type: 'handoff', id };
    case 'error': {
      const kind = str('kind');
      const message = str('message');
      return kind && message !== undefined ? { type: 'error', id, kind, message } : null;
    }
    default:
      return null;
  }
}

/** The on-device model often writes bare domains such as apple.com; Harvey's browser needs a scheme. */
export function normalizeUrl(url: string): string {
  const trimmed = url.trim();
  return BARE_DOMAIN.test(trimmed) ? 'https://' + trimmed : trimmed;
}

function isLocalTool(name: string): name is LocalToolName {
  return (LOCAL_TOOLS as readonly string[]).includes(name);
}

function decide(ending: Ending, done: string | undefined): LocalOutcome {
  if (ending.kind === 'handoff') return { kind: 'escalate' };
  const text = ending.kind === 'reply' ? ending.text.trim() : '';
  if (CLAIMS_AGENT_WORK.test(text)) return { kind: 'escalate' };
  // After an action ran, report it rather than repeat it through Grok Build.
  if (done !== undefined) return { kind: 'reply', text: text || done };
  if (ending.kind === 'failed') return { kind: 'escalate', note: ending.note };
  return text && !REFUSAL.test(text) && !CLAIMS_ACTION.test(text) ? { kind: 'reply', text } : { kind: 'escalate' };
}

const startHelper: StartHelper = path => spawn(path, [], { stdio: ['pipe', 'pipe', 'ignore'] });

/** Apple's on-device model through the long-running brain helper. One request at a time; tools run here in Harvey. */
export class LocalBrain {
  private child?: ChildProcess;
  private pending?: Pending;
  private unavailable = false;
  private warned = false;
  private nextId = 0;

  constructor(
    private readonly notice: (message: string) => void,
    private readonly helper: string = BRAIN_HELPER,
    private readonly start: StartHelper = startHelper,
    private readonly hungMs = HUNG_MS
  ) {}

  /** False when the model is unavailable or the helper is missing: requests go straight to Grok Build. */
  get usable(): boolean {
    return !this.unavailable && existsSync(this.helper);
  }

  /** Starts the helper at launch, so it reports availability and prewarms the model. */
  launch(): void {
    this.ensureHelper();
  }

  prewarm(): void {
    if (this.ensureHelper()) this.send({ type: 'prewarm' });
  }

  /** New chat: forget the on-device history. */
  reset(): void {
    this.cancel();
    this.send({ type: 'reset' });
  }

  /** Adds an exchange Harvey answered without the model (instant commands) to the on-device history. */
  remember(text: string, reply: string): void {
    this.send({ type: 'note', text, reply });
  }

  cancel(): void {
    const pending = this.pending;
    if (!pending) return;
    this.pending = undefined;
    clearTimeout(pending.timer);
    pending.resolve({ kind: 'stopped' });
  }

  stop(): void {
    this.cancel();
    const child = this.child;
    this.child = undefined;
    child?.kill();
  }

  ask(text: string, runTool: RunTool): Promise<LocalOutcome> {
    this.cancel();
    if (MEDIA_REQUEST.test(text) || TERMINAL_REQUEST.test(text)) return Promise.resolve({ kind: 'escalate' });
    const child = this.ensureHelper();
    if (!child) return Promise.resolve({ kind: 'escalate' });
    const id = ++this.nextId;
    return new Promise(resolve => {
      const timer = setTimeout(() => this.drop(child, STOPPED, 'on-device model stopped responding'), this.hungMs);
      this.pending = { id, runTool, resolve, timer, tools: Promise.resolve() };
      this.send({ type: 'ask', id, text });
    });
  }

  private ensureHelper(): ChildProcess | undefined {
    if (this.child || this.unavailable) return this.child;
    if (!existsSync(this.helper)) {
      this.warn('The on-device model helper is missing, so Harvey uses Grok Build. ' + REBUILD);
      return undefined;
    }
    const child = this.start(this.helper);
    this.child = child;
    let buffer = '';
    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => {
      buffer += chunk;
      let end: number;
      while (this.child === child && (end = buffer.indexOf('\n')) >= 0) {
        const event = parseBrainLine(buffer.slice(0, end));
        buffer = buffer.slice(end + 1);
        if (event) this.onEvent(event);
        else this.drop(child, 'The on-device model helper sent unexpected output, so Harvey used Grok Build. ' + REBUILD, NOTES.failed);
      }
    });
    child.stdin?.on('error', () => this.drop(child, STOPPED, 'on-device model stopped'));
    child.once('error', () => this.drop(child, 'The on-device model helper could not start, so Harvey uses Grok Build. ' + REBUILD, 'on-device model stopped'));
    child.once('close', () => this.drop(child, STOPPED, 'on-device model stopped'));
    return child;
  }

  private onEvent(event: BrainEvent): void {
    const pending = this.pending;
    if (event.type === 'ready') {
      if (event.available) return;
      this.unavailable = true;
      this.notice(event.message);
      if (pending) void this.end(pending, { kind: 'handoff' });
      return;
    }
    if (event.type === 'tool') {
      if (pending?.id === event.id) pending.tools = pending.tools.then(() => this.runTool(pending, event));
      else this.send({ type: 'tool_result', call: event.call, text: 'Error: this request was cancelled.' });
      return;
    }
    if (pending?.id !== event.id) return;
    if (event.type === 'reply') void this.end(pending, { kind: 'reply', text: event.text });
    else if (event.type === 'handoff') void this.end(pending, { kind: 'handoff' });
    else void this.end(pending, { kind: 'failed', note: NOTES[event.kind] ?? NOTES.failed });
  }

  /** Tool errors go back to the model as text; a thrown error would abort its whole reply. */
  private async runTool(pending: Pending, event: ToolEvent): Promise<void> {
    let text: string;
    if (this.pending !== pending) {
      text = 'Error: this request was cancelled.';
    } else if (!isLocalTool(event.name)) {
      text = 'Error: ' + event.name + ' is not available here. Call hand_off instead.';
    } else {
      const args = event.name === 'browser_open' && typeof event.args.url === 'string'
        ? { ...event.args, url: normalizeUrl(event.args.url) }
        : event.args;
      try {
        text = await pending.runTool(event.name, args);
        pending.done = text;
      } catch (error) {
        text = 'Error: ' + (error instanceof Error ? error.message : String(error));
      }
    }
    this.send({ type: 'tool_result', call: event.call, text });
  }

  /** Waits for a running tool, so Grok Build never starts while a local action is still in progress. */
  private async end(pending: Pending, ending: Ending): Promise<void> {
    clearTimeout(pending.timer);
    await pending.tools;
    if (this.pending !== pending) return;
    this.pending = undefined;
    pending.resolve(decide(ending, pending.done));
  }

  /** Forgets a dead or misbehaving helper; the next request starts a new one. */
  private drop(child: ChildProcess, message: string, note: string): void {
    if (this.child !== child) return;
    this.child = undefined;
    child.kill();
    if (!this.unavailable) this.warn(message);
    if (this.pending) void this.end(this.pending, { kind: 'failed', note });
  }

  private warn(message: string): void {
    if (this.warned) return;
    this.warned = true;
    this.notice(message);
  }

  private send(message: object): void {
    this.child?.stdin?.write(JSON.stringify(message) + '\n');
  }
}
