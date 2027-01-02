import type { RelayClient } from '../../../../../packages/core/relay-client';
import { admitQueuedMessage, controlQueuedJob, registerDirectQueue } from '.';
import type { TaskDispatchInbox } from '../inbox';
import { editQueuedJob } from '../order/edit';
import { registerTaskQueueEdit, registerTaskQueueReorder } from '../order/relay';
import { reorderChatQueue, type ChatKeyOf } from '../order/reorder';
import type { TaskQueueOrder } from '../order/store';

/**
 * What a paired phone may ask of the queue this monitor holds: leave a message in it, move, edit, cancel or
 * release one. `answers` is false for a phone that is not paired and while another process leads. Returns the
 * way to stop answering.
 */
export function servePhoneQueue(context: {
  client: RelayClient; inbox: TaskDispatchInbox; order: TaskQueueOrder; keyOf: ChatKeyOf;
  answers: (peer: string) => boolean; changed: () => void; onError: (error: unknown) => void;
}): () => void {
  const { client, inbox, order, keyOf, answers, changed, onError } = context;
  registerTaskQueueReorder((request, peer) => answers(peer) ? reorderChatQueue(request, { inbox, order, keyOf, peer }) : undefined);
  registerTaskQueueEdit((request, peer) => answers(peer) ? editQueuedJob(request, { inbox, order, keyOf, peer }) : undefined);
  registerDirectQueue({
    admit: async (message, peer) => {
      if (!answers(peer)) return false;
      const admitted = await admitQueuedMessage(message, peer, { client, inbox }).catch(error => { onError(error); return false; });
      changed();
      return admitted;
    },
    control: (request, peer) => {
      if (!answers(peer)) return undefined;
      const result = controlQueuedJob(request, { inbox, order, peer });
      changed();
      return result;
    },
  });
  return () => { registerTaskQueueReorder(undefined); registerTaskQueueEdit(undefined); registerDirectQueue(undefined); };
}
