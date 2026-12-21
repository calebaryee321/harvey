import { spawn, type ChildProcess } from 'node:child_process';

const SPOKEN_LIMIT = 400;

/** The reply as spoken: whole sentences up to about 400 characters. */
export function spokenReply(text: string): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= SPOKEN_LIMIT) return clean;
  let cut = 0;
  for (const match of clean.slice(0, SPOKEN_LIMIT + 1).matchAll(/[.!?](?= )/g)) cut = match.index + 1;
  if (cut) return clean.slice(0, cut);
  const space = clean.lastIndexOf(' ', SPOKEN_LIMIT);
  return clean.slice(0, space > 0 ? space : SPOKEN_LIMIT) + '…';
}

/** macOS system speech. Plays exactly the text it receives and replaces any current playback. */
export class LocalSpeech {
  readonly supported = process.platform === 'darwin';
  private active?: ChildProcess;

  constructor(private readonly start: typeof spawn = spawn) {}

  get speaking(): boolean {
    return this.active !== undefined;
  }

  stop(): void {
    const current = this.active;
    this.active = undefined;
    current?.kill();
  }

  speak(text: string, ended: (message: string) => void = () => undefined): void {
    this.stop();
    // Pass text on stdin. The process receives no command-line content or shell.
    const child = this.start('/usr/bin/say', [], { stdio: ['pipe', 'ignore', 'ignore'] });
    this.active = child;
    const finish = (success: boolean) => {
      if (this.active !== child) return;
      this.active = undefined;
      ended(success ? '' : 'Speech unavailable. Read the answer on screen.');
    };
    child.once('error', () => finish(false));
    child.once('close', code => finish(code === 0));
    child.stdin.once('error', () => {
      child.kill();
      finish(false);
    });
    child.stdin.end(text + '\n');
  }
}
