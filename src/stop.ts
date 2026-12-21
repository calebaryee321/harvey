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
