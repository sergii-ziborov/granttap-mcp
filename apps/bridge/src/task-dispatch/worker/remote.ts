import { admittedRoomFetch } from '../../managed-admission';
import type { PeerConfig } from '../../../../../packages/core/relay-client';
import { publicKeyIdentifier } from '../../../../../packages/core/ciphertext-recipient';
import { requestTaskJob, TaskJobHttpError } from '../../../../../packages/core/task-job-http';
import type { TaskJobRemote } from './index';
import { RelayStatusReads } from './relay-lookups';

/** The opaque job token proves that this receiver decrypted the intended operation. */
export function relayTaskJobRemote(config: PeerConfig, request: typeof fetch = fetch): TaskJobRemote {
  const reads = new RelayStatusReads();
  const transport = admittedRoomFetch(config, request);
  const recipientKeyId = publicKeyIdentifier(config.myPublicKey);
  return {
    get: job => reads.run(async () => (await requestTaskJob(config, { id: job.jobId, method: 'GET' }, transport))?.state ?? 'expired'),
    claim: async (job, claimId) => (await requestTaskJob(config, { id: job.jobId, method: 'POST', action: 'claim',
      body: { token: job.token, recipientKeyId, claimId } }, transport))?.state === 'accepted',
    finish: async (job, state, resultCode, claimId) => {
      if (!claimId) throw new Error('A durable receiver attempt was not recorded.');
      const finish = (code: string | undefined) => requestTaskJob(config, {
        id: job.jobId, method: 'POST', action: 'finish',
        body: { token: job.token, recipientKeyId, claimId, state, ...(code ? { resultCode: code } : {}) },
      }, transport);
      const current = await finish(resultCode).catch(error => {
        // Older relays reject unfamiliar codes. Finish the same attempt with their generic failure code.
        if (resultCode === 'workspace_unavailable' && error instanceof TaskJobHttpError && error.status === 400) {
          return finish('delivery_failed');
        }
        throw error;
      });
      if (current?.state !== state) throw new Error('Relay has not confirmed the task outcome');
    },
  };
}
