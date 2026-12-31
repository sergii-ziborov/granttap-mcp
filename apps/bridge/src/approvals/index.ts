/**
 * Core approval round-trip, agent-agnostic.
 *
 * Connect to the relay, send one ApprovalRequest, block until the paired phone
 * replies with a matching ApprovalDecision (or the timeout fires — fail closed,
 * i.e. deny). This is what makes a phone tap gate a real tool call.
 */
import type { PeerConfig } from "../../../../packages/core/relay-client";
import { RelayClient } from "../../../../packages/core/relay-client";
import type { ApprovalDecision, ApprovalRequest, Payload } from "../../../../packages/protocol/schema";
import {
  acceptApprovalDecision,
  markApprovalTerminal,
  registerPendingApproval,
  resolvedApprovalOutcome,
  resolvedFromOutcome,
  sendApprovalResolved,
  type ApprovalOutcome,
  type ApprovalRegistrationHandle,
} from "./state";
import { primeSessionKeys, sendSessionPayload } from "../host/session-keys";
import { controllerRelayOptions } from "../pairing/controllers";
import { applyNetworkRoute } from "../device-network/settings";
import { managedAdmissionOptions } from "../managed-admission";
import { chatIdOf } from "../task-transfer";
import { attachApprovalCancellation } from "./cancellation";

/**
 * Nobody answered — relay unreachable, or the phone never responded before the
 * timeout. Neither is a human saying no, so every hook hands the question back
 * to the agent's own permission prompt instead of denying the tool call.
 */
/** How long a provider hook waits for the phone: under the 120 s the provider gives the hook itself. */
export const PHONE_APPROVAL_WAIT_MS = 110_000;

export function isUnanswered(decision: ApprovalDecision): boolean {
  return (
    decision.decision === "deny" &&
    (decision.decidedBy === "unreachable" || decision.decidedBy === "expired")
  );
}

export type RequestApprovalOpts = {
  timeoutMs?: number;
  signal?: AbortSignal;
  /** Inject a client in tests instead of opening a socket. */
  client?: RelayClient;
};

/** Asked in the chat the person sees; the caller gets its answer under the session id it asked with. */
export async function requestApproval(
  cfg: PeerConfig,
  req: ApprovalRequest,
  opts: RequestApprovalOpts = {},
): Promise<ApprovalDecision> {
  const sessionId = chatIdOf(undefined, req.sessionId);
  if (sessionId === req.sessionId) return askPhone(cfg, req, opts);
  return { ...await askPhone(cfg, { ...req, sessionId }, opts), sessionId: req.sessionId };
}

async function askPhone(
  cfg: PeerConfig,
  req: ApprovalRequest,
  opts: RequestApprovalOpts,
): Promise<ApprovalDecision> {
  const timeoutMs = opts.timeoutMs ?? 60_000;
  const routed = applyNetworkRoute(cfg);
  const client = opts.client ?? new RelayClient(routed, {
    ...managedAdmissionOptions(routed), ...controllerRelayOptions(cfg) });
  const ownsClient = !opts.client;
  let cancelDecisionWait = () => {};
  const registration = registerPendingApproval(req);
  if (!registration.matched) {
    return failClosed(
      req,
      "Conflicting approval request id reuse was rejected before delivery",
    );
  }
  const registrationHandle = registration.handle;
  primeSessionKeys(client);
  const detachCancellation = attachApprovalCancellation(client, req, { signal: opts.signal, handle: registrationHandle,
    cancel: () => cancelDecisionWait(), close: ownsClient ? () => client.close() : undefined });

  try {
    if (opts.signal?.aborted) return failClosed(req, "The agent stopped waiting for this answer");
    if (ownsClient) {
      try {
        await client.connect();
      } catch (err) {
        const accepted = markApprovalTerminal(req.requestId, "expired", {
          decision: "deny",
          decidedBy: "unreachable",
          note: `Relay недоступен: ${(err as Error).message}`,
          sessionId: req.sessionId,
        }, Date.now(), registrationHandle);
        // Relay unreachable is a different animal from "phone stayed silent":
        // hooks translate it into "ask locally" so normal desk work keeps flowing.
        return accepted.outcome
          ? decisionFromOutcome(accepted.outcome, req)
          : {
              ...failClosed(req, `Relay недоступен: ${(err as Error).message}`),
              decidedBy: "unreachable",
            };
      }
    }
    const waiting = waitForDecision(client, req, timeoutMs, registrationHandle);
    cancelDecisionWait = waiting.cancel;
    await sendRequest(client, req, timeoutMs);
    const decision = await waiting.promise;

    if (decision) return decision;
    // `expired`, not `system`: nobody denied anything — the phone was asleep,
    // offline, or the app was killed. Hooks hand `expired` back to the agent's
    // own permission prompt. Reporting it as a plain deny bricks the agent:
    // every tool call stalls for the full timeout and then fails.
    const expired = markApprovalTerminal(req.requestId, "expired", {
      decision: "deny",
      decidedBy: "expired",
      note: "No response from phone before timeout",
      sessionId: req.sessionId,
    }, Date.now(), registrationHandle);
    if (!expired.outcome) {
      return {
        ...failClosed(req, "No response from phone before timeout"),
        decidedBy: "expired",
      };
    }
    await sendApprovalResolved(
      client,
      resolvedFromOutcome(expired.outcome, expired.request),
    ).catch(() => {});
    return decisionFromOutcome(expired.outcome, req);
  } catch (err) {
    // Transport blew up mid-flight (socket dropped, peer never attached). Like a
    // failed connect this is `unreachable`: no human ever saw the request.
    const expired = markApprovalTerminal(req.requestId, "expired", {
      decision: "deny",
      decidedBy: "unreachable",
      note: "Approval channel error",
      sessionId: req.sessionId,
    }, Date.now(), registrationHandle);
    if (!expired.outcome) {
      return {
        ...failClosed(req, `Approval channel error: ${(err as Error).message}`),
        decidedBy: "unreachable",
      };
    }
    await sendApprovalResolved(
      client,
      resolvedFromOutcome(expired.outcome, expired.request),
    ).catch(() => {});
    return decisionFromOutcome(expired.outcome, req);
  } finally {
    detachCancellation();
    cancelDecisionWait();
    if (ownsClient) client.close();
  }
}

async function sendRequest(client: RelayClient, req: ApprovalRequest, timeoutMs: number): Promise<void> {
  // The id carries no task content and lets APNs answer before iOS decrypts the card.
  const options = { ttlMs: timeoutMs, wake: true, deliveryId: req.requestId };
  if (req.sessionId) await sendSessionPayload(client, req, req.sessionId, "phone", options);
  else await client.send(req, "phone", options);
}

function waitForDecision(
  client: RelayClient, req: ApprovalRequest, timeoutMs: number,
  registrationHandle?: ApprovalRegistrationHandle,
): { promise: Promise<ApprovalDecision | null>; cancel: () => void } {
  let cancel = () => {};
  const promise = new Promise<ApprovalDecision | null>((resolve) => {
      let settled = false;
      let durablePoll: NodeJS.Timeout | undefined;
      let off = () => {};
      const finish = (decision: ApprovalDecision | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (durablePoll) clearInterval(durablePoll);
        off();
        resolve(decision);
      };
      cancel = () => finish(null);
      const timer = setTimeout(() => finish(null), timeoutMs);
      // The long-running desktop monitor may receive and durably accept the
      // same relay envelope first. Poll the shared registry so this one-shot
      // hook/MCP waiter cannot time out after the phone decision was ACKed.
      durablePoll = setInterval(() => {
        const outcome = resolvedApprovalOutcome(
          req.requestId,
          req.sessionId,
          registrationHandle,
        );
        if (outcome) finish(decisionFromOutcome(outcome, req));
      }, 200);
      off = client.onMessage(async (payload: Payload) => {
        if (payload.type !== "approval.decision") return false;
        const sameSession =
          (payload.sessionId?.trim() || undefined) ===
          (req.sessionId?.trim() || undefined);
        if (payload.requestId !== req.requestId || !sameSession) return false;
        const accepted = acceptApprovalDecision(payload, Date.now(), registrationHandle);
        if (!accepted.matched || !accepted.outcome) return false;
        const decision = decisionFromOutcome(accepted.outcome, req);
        let terminalSent = false;
        try {
          await sendApprovalResolved(
            client,
            resolvedFromOutcome(accepted.outcome, accepted.request),
          );
          terminalSent = true;
        } finally {
          // The decision is already durable even if the socket dropped while
          // sending its terminal acknowledgement. Leave the relay envelope
          // unacked in that case so the bridge/late waiter can retry it.
          finish(decision);
        }
        return terminalSent;
      });
    });
  return { promise, cancel };
}

function decisionFromOutcome(
  outcome: ApprovalOutcome,
  req: ApprovalRequest,
): ApprovalDecision {
  if (outcome.kind === "decision") return outcome.decision;
  return {
    type: "approval.decision",
    requestId: req.requestId,
    decision: outcome.resolved.decision ?? "deny",
    sessionId: req.sessionId,
    note: outcome.resolved.note,
    decidedBy: outcome.resolved.decidedBy ?? "system",
    decidedAt: outcome.resolved.resolvedAt,
  };
}

function failClosed(req: ApprovalRequest, note: string): ApprovalDecision {
  return {
    type: "approval.decision",
    requestId: req.requestId,
    decision: "deny",
    sessionId: req.sessionId,
    note,
    decidedBy: "system",
    decidedAt: Date.now(),
  };
}
