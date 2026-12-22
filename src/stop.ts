import { rmSync } from 'node:fs';

/** Everything Stop ends: the Stop button, Option+Escape and a spoken "stop" all come here. */
export interface StopParts {
  readonly speech: { stop(): void };
  readonly listener: { stop(): void };
  readonly brain: { cancel(): void };
  readonly session: { stop(): Promise<void> } | undefined;
  readonly browser: { clearTarget(): Promise<void> };
  /** Answers a pending confirmation with Cancel. */
  readonly cancelConfirm: () => void;
}

export async function stopAll(parts: StopParts): Promise<void> {
  parts.speech.stop();
  parts.listener.stop();
  parts.brain.cancel();
  parts.cancelConfirm();
  await Promise.all([parts.session?.stop(), parts.browser.clearTarget()]);
}

/** Everything quitting ends: what Stop ends, plus the helpers, the Siri socket, Chrome and the Grok Build agent. */
export interface QuitParts extends StopParts {
  readonly brain: { cancel(): void; stop(): void };
  readonly session: { stop(): Promise<void>; dispose(): Promise<void> } | undefined;
  readonly browser: { clearTarget(): Promise<void>; close(): Promise<void> };
  readonly terminal: { stop(): void };
  readonly socket: { close(): void } | undefined;
  readonly socketPath: string;
}

/** The X button and Cmd+Q. Every step runs even when an earlier one fails; the failures are reported together. */
export async function quitAll(parts: QuitParts): Promise<void> {
  parts.terminal.stop();
  parts.brain.stop();
  parts.socket?.close();
  rmSync(parts.socketPath, { force: true });
  const stopped = await Promise.allSettled([stopAll(parts)]);
  const closed = await Promise.allSettled([parts.browser.close(), parts.session?.dispose()]);
  const errors = [...stopped, ...closed].flatMap(result => result.status === 'rejected' ? [result.reason] : []);
  if (errors.length) throw new AggregateError(errors, 'Harvey could not clean up everything before quitting.');
}
