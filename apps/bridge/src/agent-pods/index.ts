/** Agent accounts (Claude Code, Kimi Code, Antigravity) that run in a Podman or Docker container here; see README.md. */
import type { AgentAccount } from "../agent-accounts/registry";
import type { PodAccount } from "./container";

export { chooseEngine, engineBinary, PodRefused, podEngineChoices, prepareEngine } from "./engine";
export { podAccountFolder, podContainerName, POD_IMAGE, type PodAccount } from "./container";
export {
  podAuthentication, podClaudeArgs, podInvocation, podRunArgs, podSeesFolder, podSignInOnComputer, type PodInvocation,
} from "./invocation";
export { POD_AGENTS, podAccountForChat, podRecipe, type ChatPodAccount, type PodRecipe } from "./recipes";
export { podStatus, readyPod, removePod, resetPodLifecycle, setUpPod } from "./lifecycle";

/** An account that runs in a pod. */
export const isPodAccount = (account: AgentAccount | undefined): account is PodAccount => !!account?.pod;
