/** Claude Code accounts that run in a Podman or Docker container on this computer; see README.md. */
import type { AgentAccount } from "../agent-accounts/registry";
import type { PodAccount } from "./container";

export { chooseEngine, engineBinary, PodRefused, podEngineChoices, prepareEngine } from "./engine";
export { podContainerName, POD_IMAGE, type PodAccount } from "./container";
export { podAuthentication, podClaudeArgs, podInvocation, podSeesFolder, type PodInvocation } from "./invocation";
export { podStatus, readyPod, removePod, resetPodLifecycle, setUpPod } from "./lifecycle";

/** An account that runs in a pod. */
export const isPodAccount = (account: AgentAccount | undefined): account is PodAccount => !!account?.pod;
