import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import type { ConfirmFn } from './browser';
import { isRiskyCommand, terminalDiagnostic, touchesCredentials } from './gate';

/** No answer within 2 minutes counts as Deny. */
export const PERMISSION_TIMEOUT_MS = 120_000;
export const DENIED = 'The user denied this command.';
const NOT_SHARED = 'The command ran. Its output was not shared with Grok Build.';
const STOPPED = 'Stopped by the user.';
const RUN_TIMEOUT_MS = 60_000;
/** Like execFile's maxBuffer: more output than this stops the command. */
const MAX_OUTPUT = 1024 * 1024;
/** How much of the result the card can show and the user can share. */
const OUTPUT_LIMIT = 8_000;
const SUDO = /\bsudo\b/i;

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

/** Never include device names, battery IDs, stderr or unrecognized output in an automatic reply. */
function diagnosticResult(file: string, stdout: string): string {
  if (file === '/bin/df') {
    const [, total, , free] = stdout.split('\n')[1]?.trim().split(/\s+/) ?? [];
    const size = /^\d+(?:\.\d+)?(?:B|[KMGTPE]i?)$/;
    if (size.test(total) && size.test(free)) return `Storage: ${free} free of ${total}.`;
    return 'Could not read available storage.';
  }
  const battery = /\b(100|[1-9]?\d)%/.exec(stdout);
  return battery ? `Battery: ${battery[1]}%.` : 'Could not read battery level.';
}

/** Shell execution and sharing its output each require their own click. */
export class HarveyTerminal {
  private readonly running = new Set<(why: string) => void>();
  /** Stop also invalidates late answers to either confirmation. */
  private generation = 0;

  constructor(
    private readonly confirm: ConfirmFn,
    /** Local card only. This receives output even if sharing is declined. */
    private readonly report: (text: string) => void = () => undefined,
    private readonly timeoutMs = RUN_TIMEOUT_MS
  ) {}

  async run(command: string, reason: string): Promise<string> {
    if (SUDO.test(command)) {
      return 'Not run: Harvey never runs sudo, because it needs the user\'s password in a real terminal. Tell the user to run it in Terminal themselves: ' + command;
    }
    const generation = this.generation;
    const diagnostic = terminalDiagnostic(command);
    if (!diagnostic) {
      const allowed = await this.confirm({
        message: reason,
        voiceApproval: false,
        command: { text: command, risky: isRiskyCommand(command), credentials: touchesCredentials(command) },
        timeoutMs: PERMISSION_TIMEOUT_MS
      });
      if (generation !== this.generation) return STOPPED;
      if (allowed !== true) return DENIED;
    }
    this.report('$ ' + command);
    const { file, args } = diagnostic ?? { file: '/bin/zsh', args: ['-c', command] };
    const { code, signal, stdout, stderr, note } = await this.exec(file, args);
    if (generation !== this.generation) return STOPPED;
    if (diagnostic) {
      const result = note ?? (code === 0 ? diagnosticResult(file, stdout) : 'The diagnostic failed.');
      this.report(result);
      return result;
    }
    const result = formatResult(note ?? (code === null ? 'Ended by ' + signal + '.' : 'Exit code: ' + code), stdout, stderr);
    this.report(result);
    if (note) return note;
    const share = await this.confirm({
      message: 'Share this command output with Grok Build?',
      voiceApproval: false,
      sharePreview: result,
      timeoutMs: PERMISSION_TIMEOUT_MS
    });
    if (generation !== this.generation) return STOPPED;
    if (share === true) return result;
    this.report(NOT_SHARED);
    return NOT_SHARED;
  }

  /** Ends every running command, including pipelines and background jobs it started. */
  stop(): void {
    this.generation++;
    for (const end of this.running) end(STOPPED);
  }

  private exec(file: string, args: readonly string[]): Promise<{
    code: number | null; signal: NodeJS.Signals | null; stdout: string; stderr: string; note?: string;
  }> {
    return new Promise((resolve, reject) => {
      // Its own process group, so ending it kills `du … | sort` as a whole, not just zsh.
      const child = spawn(file, args, { cwd: homedir(), detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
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
      let bytes = 0;
      const checkSize = (chunk: string) => {
        bytes += Buffer.byteLength(chunk);
        if (bytes > MAX_OUTPUT) end('Stopped: the command printed more than 1 MB.');
      };
      this.running.add(end);
      child.stdout.setEncoding('utf8').on('data', (chunk: string) => { stdout += chunk; checkSize(chunk); });
      child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr += chunk; checkSize(chunk); });
      child.once('error', error => {
        done();
        reject(new Error('Could not start ' + file + ': ' + error.message));
      });
      child.once('close', (code, signal) => {
        done();
        resolve({ code, signal, stdout, stderr, note });
      });
    });
  }
}
