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
}

/** The X button and Cmd+Q. Every step runs even when an earlier one fails; the failures are reported together. */
export async function quitAll(parts: QuitParts): Promise<void> {
  const stopping = stopAll(parts);
  parts.terminal.stop();
  parts.brain.stop();
  // net.Server removes its own Unix socket on close. Never unlink an unrelated path if listen failed.
  parts.socket?.close();
  const stopped = await Promise.allSettled([stopping]);
  const closed = await Promise.allSettled([parts.browser.close(), parts.session?.dispose()]);
  const errors = [...stopped, ...closed].flatMap(result => result.status === 'rejected' ? [result.reason] : []);
  if (errors.length) throw new AggregateError(errors, 'Harvey could not clean up everything before quitting.');
}
