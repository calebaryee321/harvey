import { spawn, type ChildProcess } from 'node:child_process';

/** macOS system speech. Plays exactly the text it receives and replaces any current playback. */
export class LocalSpeech {
  readonly supported = process.platform === 'darwin';
  private active?: ChildProcess;

  constructor(private readonly start: typeof spawn = spawn) {}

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
