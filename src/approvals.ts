import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { oneAtATime, type ConfirmRequest } from './browser';

/** Shared tool instances may ask after several awaits. Never infer their turn from the currently visible chat. */
export const toolTurn = new AsyncLocalStorage<AbortSignal>();
export type Approval = ConfirmRequest & { readonly id: string };

export function spokenQuestion(request: ConfirmRequest): string {
  if (request.sharePreview !== undefined) return 'Review the output before sharing it with Grok Build.';
  if (request.command) return 'Harvey needs permission to run a command.';
  return request.message;
}

export class Approvals {
  private pending?: { id: string; finish: (accepted: boolean) => void };

  constructor(
    private readonly show: (request: Approval) => void,
    private readonly hide: (accepted: boolean) => void
  ) {}

  readonly ask = (request: ConfirmRequest): Promise<boolean> => {
    if (toolTurn.getStore()?.aborted !== false) return Promise.resolve(false);
    return this.enqueue(request);
  };

  private readonly enqueue = oneAtATime(request => {
    // Stop can arrive while another card is visible.
    const turn = toolTurn.getStore();
    if (!turn || turn.aborted) return Promise.resolve(false);
    const id = randomUUID();
    return new Promise<boolean>(resolve => {
      const decline = () => this.answer(id, false);
      const timer = request.timeoutMs === undefined ? undefined : setTimeout(decline, request.timeoutMs);
      turn.addEventListener('abort', decline, { once: true });
      this.pending = {
        id,
        finish: accepted => {
          clearTimeout(timer);
          turn.removeEventListener('abort', decline);
          this.pending = undefined;
          this.hide(accepted);
          resolve(accepted);
        }
      };
      this.show({ ...request, id, voiceApproval: false });
    });
  });

  answer(id: unknown, accepted: unknown): void {
    if (this.pending && this.pending.id === id && typeof accepted === 'boolean') this.pending.finish(accepted);
  }

  cancel(): void {
    this.pending?.finish(false);
  }
}
