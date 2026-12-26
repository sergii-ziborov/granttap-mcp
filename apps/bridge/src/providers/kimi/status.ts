import { reportedVersion } from '../../tools/reported-version';
import { binaryVersion } from '../../tools/version';
import { lastSuccessfulRecordedTurn } from '../../sessions/recorded-conversations';

export async function kimiStatus(command: string, env: NodeJS.ProcessEnv) {
  return {
    version: binaryVersion(command) ?? await reportedVersion(command, env),
    lastSuccessfulTurnAt: lastSuccessfulRecordedTurn('kimi'),
  };
}
