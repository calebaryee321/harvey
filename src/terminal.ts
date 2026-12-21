import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import type { ConfirmFn } from './browser';
import { isReadOnlyCommand, isRiskyCommand, touchesCredentials } from './gate';

/** No answer within 2 minutes counts as Deny. */
export const PERMISSION_TIMEOUT_MS = 120_000;
export const DENIED = 'The user denied this command.';
const RUN_TIMEOUT_MS = 60_000;
/** Like execFile's maxBuffer: more output than this stops the command. */
const MAX_OUTPUT = 1024 * 1024;
/** How much of the result the model and the card get. */
const OUTPUT_LIMIT = 8_000;
const SUDO = /\bsudo\b/;

function killGroup(pid: number | undefined): void {
  if (pid === undefined) return;
  try {
    process.kill(-pid, 'SIGKILL');
  } catch (error) {
    // ESRCH: the whole group has already exited.
    if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
  }
}

function formatResult(ended: string, stdout: string, stderr: string): string {
  const parts = [ended];
  if (stdout.trim()) parts.push('stdout:\n' + stdout.trimEnd());
  if (stderr.trim()) parts.push('stderr:\n' + stderr.trimEnd());
  if (parts.length === 1) parts.push('(no output)');
  const text = parts.join('\n');
  if (text.length <= OUTPUT_LIMIT) return text;
  return text.slice(0, OUTPUT_LIMIT) + '\n[Output truncated: showing the first ' + OUTPUT_LIMIT + ' of ' + text.length + ' characters.]';
}

/** run_command: read-only commands run right away; anything else only after the user allows that exact text. */
export class HarveyTerminal {
  /** Ends a running command, with the reason given to the model. */
  private readonly running = new Set<(why: string) => void>();
  /** "Allow all commands in this chat": risky and credential commands still ask. */
  private allowAll = false;

  constructor(
    private readonly confirm: ConfirmFn,
    /** Shows the command when it starts and its result when it ends, on the request's card. */
    private readonly report: (text: string) => void = () => undefined,
    private readonly timeoutMs = RUN_TIMEOUT_MS
  ) {}

  async run(command: string, reason: string): Promise<string> {
    if (SUDO.test(command)) {
      return 'Not run: Harvey never runs sudo, because it needs the user\'s password in a real terminal. Tell the user to run it in Terminal themselves: ' + command;
    }
    const risky = isRiskyCommand(command);
    const credentials = touchesCredentials(command);
    if (!isReadOnlyCommand(command) && !(this.allowAll && !risky && !credentials)) {
      const allowed = await this.confirm({
        message: reason,
        voiceApproval: false,
        command: { text: command, risky, credentials },
        timeoutMs: PERMISSION_TIMEOUT_MS
      });
      if (!allowed) return DENIED;
    }
    this.report('$ ' + command);
    const result = await this.exec(command);
    this.report(result);
    return result;
  }

  allowAllInChat(): void {
    this.allowAll = true;
  }

  newChat(): void {
    this.allowAll = false;
  }

  /** Ends every running command, including pipelines and background jobs it started. */
  stop(): void {
    for (const end of this.running) end('Stopped by the user.');
  }

  private exec(command: string): Promise<string> {
    return new Promise((resolve, reject) => {
      // Its own process group, so ending it kills `du … | sort` as a whole, not just zsh.
      const child = spawn('/bin/zsh', ['-c', command], { cwd: homedir(), detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
      let stdout = '';
      let stderr = '';
      let note: string | undefined;
      const end = (why: string) => {
        if (note !== undefined) return;
        note = why;
        killGroup(child.pid);
      };
      const timer = setTimeout(() => end('Stopped after ' + this.timeoutMs / 1000 + ' seconds: the command took too long.'), this.timeoutMs);
      const done = () => {
        clearTimeout(timer);
        this.running.delete(end);
      };
      const checkSize = () => {
        if (stdout.length + stderr.length > MAX_OUTPUT) end('Stopped: the command printed more than 1 MB.');
      };
      this.running.add(end);
      child.stdout.setEncoding('utf8').on('data', (chunk: string) => { stdout += chunk; checkSize(); });
      child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr += chunk; checkSize(); });
      child.once('error', error => {
        done();
        reject(new Error('Could not start /bin/zsh: ' + error.message));
      });
      child.once('close', (code, signal) => {
        done();
        resolve(formatResult(note ?? (code === null ? 'Ended by ' + signal + '.' : 'Exit code: ' + code), stdout, stderr));
      });
    });
  }
}
