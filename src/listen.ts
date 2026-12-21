import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

/** Built from native/listen.swift by `npm run build`. */
export const LISTEN_HELPER = join(__dirname, '..', 'harvey-listen');
const REBUILD = 'Run npm run build in the HARVEY folder, then restart Harvey.';

export interface ListenEvents {
  readonly onListening: () => void;
  readonly onPartial: (text: string) => void;
  /** Called once per session unless stop() came first. Empty text means nothing was heard. */
  readonly onEnd: (text: string, error?: string) => void;
}

export type StartHelper = (path: string) => ChildProcess;

type HelperEvent =
  | { readonly type: 'listening' }
  | { readonly type: 'partial'; readonly text: string }
  | { readonly type: 'final'; readonly text: string }
  | { readonly type: 'error'; readonly message: string };

function parseHelperLine(line: string): HelperEvent | null {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return null;
  }
  const event = value as { type?: unknown; text?: unknown; message?: unknown } | null;
  const text = typeof event?.text === 'string' ? event.text : undefined;
  const message = typeof event?.message === 'string' ? event.message : undefined;
  switch (event?.type) {
    case 'listening': return { type: 'listening' };
    case 'partial': return text === undefined ? null : { type: 'partial', text };
    case 'final': return text === undefined ? null : { type: 'final', text };
    case 'error': return message === undefined ? null : { type: 'error', message };
    default: return null;
  }
}

const startHelper: StartHelper = path => spawn(path, [], { stdio: ['ignore', 'pipe', 'ignore'] });

/** On-device speech-to-text. One listening session at a time; each session is one helper process. */
export class LocalListener {
  readonly supported = process.platform === 'darwin';
  private active?: ChildProcess;

  constructor(
    private readonly helper: string = LISTEN_HELPER,
    private readonly start: StartHelper = startHelper
  ) {}

  stop(): void {
    const current = this.active;
    this.active = undefined;
    current?.kill();
  }

  listen(events: ListenEvents): void {
    this.stop();
    if (!existsSync(this.helper)) {
      events.onEnd('', 'The voice helper is missing. ' + REBUILD);
      return;
    }
    const child = this.start(this.helper);
    this.active = child;
    let heard = '';
    let error: string | undefined;
    let pending = '';
    const finish = (fallback?: string) => {
      if (this.active !== child) return;
      this.active = undefined;
      const message = error ?? fallback;
      events.onEnd(message ? '' : heard, message);
    };
    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => {
      if (this.active !== child) return;
      pending += chunk;
      let end: number;
      while ((end = pending.indexOf('\n')) >= 0) {
        const event = parseHelperLine(pending.slice(0, end));
        pending = pending.slice(end + 1);
        if (!event) {
          error = 'The voice helper sent unexpected output. ' + REBUILD;
          finish();
          child.kill();
          return;
        }
        if (event.type === 'listening') events.onListening();
        else if (event.type === 'partial') events.onPartial(event.text);
        else if (event.type === 'final') heard = event.text;
        else error = event.message;
      }
    });
    child.once('error', () => finish('The voice helper could not start. ' + REBUILD));
    child.once('close', code => finish(code === 0 ? undefined : 'Listening stopped unexpectedly.'));
  }
}

const YES = /^(yes|yeah|yep|confirm|confirmed|do it|go ahead)( please)?$/;
const NO = /^(no|nope|cancel|stop|don't|do not|never mind)\b/;

/** Exact short answers only, so stray speech never approves anything. */
export function parseConfirmReply(text: string): 'yes' | 'no' | null {
  const words = text.toLowerCase().replace(/’/g, "'").replace(/[^a-z' ]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (YES.test(words)) return 'yes';
  if (NO.test(words)) return 'no';
  return null;
}
