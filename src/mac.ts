import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);

/** Open a macOS application by name via `open -a` (no shell). */
export async function openApp(name: string): Promise<string> {
  const trimmed = name.trim();
  if (!trimmed) throw new Error('open_app requires a non-empty application name.');
  await run('open', ['-a', trimmed]);
  return 'Opened ' + trimmed;
}

/**
 * Set system volume 0–100, or mute when level is 'mute'.
 * Uses a fixed osascript argv list; never interpolates into a shell.
 */
export async function setVolume(level: number | 'mute'): Promise<string> {
  if (level === 'mute') {
    await run('osascript', ['-e', 'set volume with output muted']);
    return 'Muted system volume.';
  }
  if (!Number.isInteger(level) || level < 0 || level > 100) {
    throw new Error('set_volume level must be an integer 0–100, or "mute".');
  }
  // AppleScript output volume is 0–100.
  await run('osascript', ['-e', 'set volume without output muted', '-e', 'set volume output volume ' + level]);
  return 'Set system volume to ' + level + '.';
}

/** Unmute system output without changing the level. */
export async function unmute(): Promise<string> {
  await run('osascript', ['-e', 'set volume without output muted']);
  return 'Unmuted system volume.';
}
