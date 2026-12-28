import type { AgentAccountAuthentication } from "../../../../packages/protocol/schema";
import { providerEnvironment, reportedAuthentication } from "../device-management/provider-command";
import { resolveClaudeBinary } from "../providers/claude-bin";
import { claudeAccountEnvironment } from "./chats";
import { engineBinary } from "../agent-pods/engine";
import { podAuthentication, podSignInOnComputer } from "../agent-pods/invocation";
import { podStatus } from "../agent-pods/lifecycle";
import type { AgentAccount } from "./registry";

/** How long a read of an account's sign-in is used before it is read again, in the background. */
export const ACCOUNT_AUTH_TTL_MS = 60_000;

type Entry = { value: AgentAccountAuthentication; at: number; pending?: Promise<AgentAccountAuthentication> };

/** `claude auth status --json` with the account's folder; 8 seconds at most, and unknown when it cannot tell. */
async function read(account: AgentAccount): Promise<AgentAccountAuthentication> {
  if (account.pod) {
    const pod = { ...account, pod: account.pod };
    // Kimi Code's sign-in is a file in the account's folder, read here; the others' are asked of the pod's agent,
    // and until the pod runs nobody can tell.
    const here = podSignInOnComputer(pod);
    if (here) return here;
    const binary = engineBinary(account.pod.engine);
    return binary && podStatus(pod).phase === "ready" ? podAuthentication(binary, pod, providerEnvironment()) : "unknown";
  }
  const reported = await reportedAuthentication("claude", resolveClaudeBinary().path,
    claudeAccountEnvironment(providerEnvironment(), account));
  return reported === "not-installed" ? "unknown" : reported;
}

const entries = new Map<string, Entry>();

function refresh(account: AgentAccount, now: number): Promise<AgentAccountAuthentication> {
  const entry: Entry = entries.get(account.id) ?? { value: "unknown", at: 0 };
  if (entry.pending) return entry.pending;
  entries.set(account.id, entry);
  entry.pending = read(account).catch(() => "unknown" as const).then((value) => {
    if (entries.get(account.id) === entry) Object.assign(entry, { value, at: now });
    return value;
  }).finally(() => { entry.pending = undefined; });
  return entry.pending;
}

/**
 * The account's sign-in as last read, without waiting: `unknown` until the first read ends. A read older than
 * a minute is started again in the background, so a catalog never waits on Claude Code.
 */
export function cachedAccountAuthentication(account: AgentAccount, now = Date.now()): AgentAccountAuthentication {
  const entry = entries.get(account.id);
  if (!entry || now - entry.at >= ACCOUNT_AUTH_TTL_MS) void refresh(account, now);
  return entries.get(account.id)?.value ?? "unknown";
}

/** The account's sign-in, read again when the last read is older than a minute; for the management snapshot. */
export function accountAuthentication(account: AgentAccount, now = Date.now()): Promise<AgentAccountAuthentication> {
  const entry = entries.get(account.id);
  return entry && !entry.pending && now - entry.at < ACCOUNT_AUTH_TTL_MS ? Promise.resolve(entry.value) : refresh(account, now);
}

/** A sign-in finished or the account went: the next status reads it again. */
export function forgetAccountAuthentication(id: string): void {
  entries.delete(id);
}
