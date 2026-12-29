import type { RepositoryFacts } from "..";
import { checkoutFingerprint } from "./fingerprint";

const MAX_FOLDERS = 1_024;
/** Settings a fingerprint does not follow, such as an included file, are noticed after this long. */
const REREAD_MS = 10 * 60_000;

type Known = { fingerprint: string; readAt: number; facts: RepositoryFacts };

/**
 * Repository facts read by Git once and reused while the files they come from are unchanged. Every folder of
 * every chat used to cost four Git processes twice a minute: twenty a second on the owner's Mac, with the
 * phone's own requests waiting behind them.
 */
export function createCheckoutFacts(read: (cwd: string) => Promise<RepositoryFacts>,
  fingerprint: (cwd: string) => string | undefined = checkoutFingerprint, now: () => number = Date.now) {
  const known = new Map<string, Known>();
  return async (cwd: string): Promise<RepositoryFacts> => {
    // Taken before Git runs: a change during the reading makes the next look read again.
    const current = fingerprint(cwd), saved = known.get(cwd), at = now();
    if (saved && saved.fingerprint === current && at >= saved.readAt && at - saved.readAt < REREAD_MS) {
      return { ...saved.facts };
    }
    known.delete(cwd);
    const facts = await read(cwd);
    if (current !== undefined && !facts.unanswered) {
      if (known.size >= MAX_FOLDERS) known.delete(known.keys().next().value!);
      known.set(cwd, { fingerprint: current, readAt: at, facts: { ...facts } });
    }
    return facts;
  };
}
