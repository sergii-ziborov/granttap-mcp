import { reportedVersion } from '../../tools/reported-version';
import { lastSuccessfulRecordedTurn } from '../../sessions/recorded-conversations';

export async function antigravityStatus(command: string, env: NodeJS.ProcessEnv) {
  return {
    version: await reportedVersion(command, env),
    lastSuccessfulTurnAt: lastSuccessfulRecordedTurn('antigravity'),
  };
}
