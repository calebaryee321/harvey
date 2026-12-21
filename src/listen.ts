import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

/** Built from native/listen.swift by `npm run build`. */
export const LISTEN_HELPER = join(__dirname, '..', 'harvey-listen');
const REBUILD = 'Run npm run build in the HARVEY folder, then restart Harvey.';

/**
 * Time without recognizer results before Harvey sends, when the recognizer has closed the sentence.
 * It reports in roughly one-second steps and closes a segment about 1 s after speech stops,
 * so this tolerates pauses of about 2 s.
 */
export const SENTENCE_PAUSE_MS = 2500;
/** When the sentence is still open, or stops mid-phrase such as "send an email to" or half an address. */
export const OPEN_PAUSE_MS = 4000;
export const NO_SPEECH_MS = 8000;
export const MAX_LISTEN_MS = 60_000;

// "too": the recognizer often finalizes a "to" followed by a pause as "too."
const MID_PHRASE = /(?:,|@|\b(?:to|too|and|or|but|at|dot|the|a|an|my|your|for|with|from|of|in|on|about|that|saying|subject)|\bat\s+[a-z0-9-]+)$/i;

export interface ListenEvents {
  readonly onListening: () => void;
  readonly onPartial: (text: string) => void;
  /** Called once per session unless stop() came first. Empty text means nothing was heard. */
  readonly onEnd: (text: string, error?: string) => void;
}

export type StartHelper = (path: string) => ChildProcess;

/** Finalized segments in order, plus the volatile text of the segment still being spoken. */
export interface Heard {
  readonly finished: readonly string[];
  readonly volatile: string;
}

export const NOTHING_HEARD: Heard = { finished: [], volatile: '' };

/** A final result closes its segment; a volatile one replaces only the previous volatile text. */
export function addResult(heard: Heard, text: string, isFinal: boolean): Heard {
  return isFinal ? { finished: [...heard.finished, text], volatile: '' } : { finished: heard.finished, volatile: text };
}

export function heardText(heard: Heard): string {
  return [...heard.finished, heard.volatile].map(part => part.trim()).filter(Boolean).join(' ');
}

export function pauseAllowance(text: string): number {
  const trimmed = text.trim();
  const closed = /[.!?…]$/.test(trimmed) && !MID_PHRASE.test(trimmed.replace(/[.!?…]+$/, ''));
  return closed ? SENTENCE_PAUSE_MS : OPEN_PAUSE_MS;
}

type HelperEvent =
  | { readonly type: 'listening' }
  | { readonly type: 'result'; readonly text: string; readonly final: boolean }
  | { readonly type: 'error'; readonly message: string };

function parseHelperLine(line: string): HelperEvent | null {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return null;
  }
  const event = value as { type?: unknown; text?: unknown; final?: unknown; message?: unknown } | null;
  switch (event?.type) {
    case 'listening':
      return { type: 'listening' };
    case 'result':
      return typeof event.text === 'string' && typeof event.final === 'boolean'
        ? { type: 'result', text: event.text, final: event.final }
        : null;
    case 'error':
      return typeof event.message === 'string' ? { type: 'error', message: event.message } : null;
    default:
      return null;
  }
}

const startHelper: StartHelper = path => spawn(path, [], { stdio: ['pipe', 'pipe', 'ignore'] });

interface Session {
  readonly child: ChildProcess;
  readonly finish: () => void;
  readonly clearTimers: () => void;
}

/** On-device speech-to-text. One listening session at a time; each session is one helper process. */
export class LocalListener {
  readonly supported = process.platform === 'darwin';
  private session?: Session;

  constructor(
    private readonly helper: string = LISTEN_HELPER,
    private readonly start: StartHelper = startHelper
  ) {}

  /** Cancels listening without reporting anything. */
  stop(): void {
    const session = this.session;
    this.session = undefined;
    session?.clearTimers();
    session?.child.kill();
  }

  /** Stops listening now and reports everything heard so far. */
  finish(): void {
    this.session?.finish();
  }

  listen(events: ListenEvents): void {
    this.stop();
    if (!existsSync(this.helper)) {
      events.onEnd('', 'The voice helper is missing. ' + REBUILD);
      return;
    }
    const child = this.start(this.helper);
    let heard = NOTHING_HEARD;
    let error: string | undefined;
    let pending = '';
    let pause: NodeJS.Timeout | undefined;
    let noSpeech: NodeJS.Timeout | undefined;
    let limit: NodeJS.Timeout | undefined;
    const clearTimers = () => {
      clearTimeout(pause);
      clearTimeout(noSpeech);
      clearTimeout(limit);
    };
    // The helper finalizes and exits when its stdin closes.
    const finish = () => {
      clearTimers();
      child.stdin?.end();
    };
    const session: Session = { child, finish, clearTimers };
    this.session = session;
    const end = (fallback?: string) => {
      if (this.session !== session) return;
      this.session = undefined;
      clearTimers();
      const message = error ?? fallback;
      events.onEnd(message ? '' : heardText(heard), message);
    };
    // The helper may exit before Harvey closes its stdin; the close event reports the outcome.
    child.stdin?.on('error', () => undefined);
    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => {
      if (this.session !== session) return;
      pending += chunk;
      let newline: number;
      while ((newline = pending.indexOf('\n')) >= 0) {
        const event = parseHelperLine(pending.slice(0, newline));
        pending = pending.slice(newline + 1);
        if (!event) {
          error = 'The voice helper sent unexpected output. ' + REBUILD;
          end();
          child.kill();
          return;
        }
        if (event.type === 'error') {
          error = event.message;
        } else if (event.type === 'listening') {
          events.onListening();
          noSpeech = setTimeout(finish, NO_SPEECH_MS);
          limit = setTimeout(finish, MAX_LISTEN_MS);
        } else {
          heard = addResult(heard, event.text, event.final);
          const text = heardText(heard);
          events.onPartial(text);
          if (text) {
            clearTimeout(noSpeech);
            clearTimeout(pause);
            pause = setTimeout(finish, pauseAllowance(text));
          }
        }
      }
    });
    child.once('error', () => end('The voice helper could not start. ' + REBUILD));
    child.once('close', code => end(code === 0 ? undefined : 'Listening stopped unexpectedly.'));
  }
}

const YES = /^(yes|yeah|yep|confirm|confirmed|do it|go ahead)( please)?$/;
const NO = /^(no|nope|cancel|stop|don't|do not|never mind)\b/;
const STOP = /^(stop|stop it|cancel|never ?mind)$/;

function words(text: string): string {
  return text.toLowerCase().replace(/’/g, "'").replace(/[^a-z' ]+/g, ' ').replace(/\s+/g, ' ').trim();
}

/** Exact short answers only, so stray speech never approves anything. */
export function parseConfirmReply(text: string): 'yes' | 'no' | null {
  const reply = words(text);
  if (YES.test(reply)) return 'yes';
  if (NO.test(reply)) return 'no';
  return null;
}

/** Only the whole utterance counts, so "stop the music" stays a request. */
export function isStopCommand(text: string): boolean {
  return STOP.test(words(text));
}
