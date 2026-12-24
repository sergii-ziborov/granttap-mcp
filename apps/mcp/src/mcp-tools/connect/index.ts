import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { ConnectionState, connectionOutput } from "../../connection-center/state";
import { CONNECTION_WIDGET_URI } from "./widget";
import { registerRuntimeUpdateControl } from "../../connection-center/update-controls";
import { callingChat } from "../../status/chat-status";
import { connect, connectionResult, signIn, type ConnectOptions } from "./account-first";

const widgetMeta = {
  ui: { resourceUri: CONNECTION_WIDGET_URI, visibility: ["model", "app"] },
  "openai/widgetAccessible": true,
  "openai/outputTemplate": CONNECTION_WIDGET_URI,
  "openai/toolInvocation/invoking": "Opening GrantTap…",
  "openai/toolInvocation/invoked": "GrantTap is ready.",
};

const changes = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false,
};

// The page it opens can move this computer out of its automatic account into another one.
const movesAccount = { ...changes, destructiveHint: true };

const SIGN_IN = "Optional: give this computer's automatic GrantTap account its first passkey or login, or sign this "
  + "computer in to an existing account with its passkey or login (its automatic account goes along when it holds nothing but this computer; otherwise this computer moves alone). Pairing "
  + "needs neither: with a GrantTap app that has QR sign-in, scanning the QR from connect signs this computer in; with an "
  + "older app, or a QR that carries no sign-in, this page is how this computer signs in. Use it when the person asks "
  + "to add a passkey or login, or to move this computer into an account they already have; connection_status shows "
  + "accountLink.automatic true while the account has neither. Returns passkeyUrl, a granttap.com page for one use "
  + "within 15 minutes (also on the connection card), where the passkey or password is entered; never ask for them "
  + "in chat. Existing QR pairings are unchanged. Not for signing in to other services on the phone: that is "
  + "request_sign_in.";

export function registerConnectTool(server: McpServer): void {
  const state = new ConnectionState();
  registerRuntimeUpdateControl(server, () => connectionResult(state), widgetMeta);
  let pendingCall: Promise<CallToolResult> | null = null;
  const perform = (options: ConnectOptions = {}) => {
    if (pendingCall) return pendingCall;
    pendingCall = connect(state, options).finally(() => { pendingCall = null; });
    return pendingCall;
  };
  server.registerTool("connection_status", {
    title: "GrantTap connection center",
    description: "Read GrantTap's state on this computer without changing it: whether it is signed in to a GrantTap "
      + "account (accountLink: ok, none, revoked, not covered by the subscription, or unreachable, and automatic while "
      + "that account has no passkey or login yet), the pairing "
      + "and every paired phone with its id and when it last reached this computer (pass ids of unused ones to "
      + "remove_phones), any open pairing QR, relay reachability, provider readiness, the runtime version and any newer "
      + "one waiting to take over and what it waits for, and, for the calling chat (Claude Code, Codex, Grok Build, "
      + "Cursor), how many phone messages are queued to reach it after this turn and whether it continues by itself "
      + "after a subscription limit. Shows the connection card where the host renders one. Use it to diagnose sign-in, "
      + "pairing or phone delivery, and before long repository-wide work. Never creates, replaces or removes a pairing.",
    inputSchema: {},
    outputSchema: connectionOutput,
    annotations: { ...changes, readOnlyHint: true, idempotentHint: true },
    _meta: widgetMeta,
  }, async (args) => connectionResult(state, callingChat("connection_status", args ?? {})));
  server.registerTool("sign_in", {
    title: "Add a passkey or login to this computer's GrantTap account",
    description: SIGN_IN,
    inputSchema: {},
    outputSchema: connectionOutput,
    annotations: movesAccount,
    _meta: widgetMeta,
  }, async () => signIn(state));
  server.registerTool("connect_with_passkey", {
    title: "Add a passkey or login to this computer's GrantTap account (deprecated name)",
    description: "Deprecated alias of sign_in, kept one more release; use sign_in. Same behavior: returns passkeyUrl, "
      + "the optional granttap.com page to give this computer's automatic GrantTap account its first passkey or login, "
      + "or to sign it in to an existing account.",
    inputSchema: {},
    outputSchema: connectionOutput,
    annotations: movesAccount,
    _meta: widgetMeta,
  }, async () => signIn(state));
  server.registerTool(
    "connect",
    {
      description: "Connect this computer to the GrantTap phone app, QR first. Not paired: shows a one-time pairing QR "
        + "on the connection card (never in chat), signed in or not; scanning it with GrantTap pairs the phone and signs "
        + "in with no passkey (with a GrantTap app that has QR sign-in): this computer joins the phone's GrantTap "
        + "account, the phone joins this computer's, or both share an automatic account this computer creates for "
        + "itself. Paired but not signed in, or signed out by GrantTap: gives this computer an automatic account and "
        + "shows a reconnect QR on the card, whose scan signs it in. When GrantTap's account service cannot give the QR "
        + "a sign-in and this computer is not signed in, it also returns passkeyUrl, the sign-in page of sign_in. "
        + "Paired and signed in: shows the card with the saved pairing and starts the relay link. Returns the same "
        + "state as connection_status. For a QR to restore a phone or add another device, use reconnect; a passkey or "
        + "login is optional (sign_in).",
      inputSchema: {},
      outputSchema: connectionOutput,
      annotations: changes,
      _meta: widgetMeta,
    },
    async (): Promise<CallToolResult> => perform(),
  );
  server.registerTool(
    "reconnect",
    {
      description: "After the person confirms, show a new one-time pairing QR, valid 15 minutes, on the connection "
        + "card; its scan signs in the same way as connect's (an automatic account is made first when this computer "
        + "has no working sign-in on GrantTap's relay). mode=reconnect offers this "
        + "computer's existing phone pairing again, for a phone that lost it; mode=add_device enrolls one more phone or "
        + "iPad with its own key (at most 16 added keys; at the limit the added phone longest unseen, if unseen for 24 "
        + "hours, gives its place; one never scanned is dropped). The current room and paired phones keep working. Pass "
        + "confirmed=true only after the person agreed.",
      inputSchema: {
        confirmed: z.boolean().describe("True only after the user confirms showing a new QR"),
        mode: z.enum(["reconnect", "add_device"]).default("reconnect"),
      },
      outputSchema: connectionOutput,
      annotations: { ...changes, destructiveHint: true },
      _meta: widgetMeta,
    },
    async ({ confirmed, mode }): Promise<CallToolResult> => confirmed
      ? perform({ issue: true, addController: mode === "add_device" })
      : ({ isError: true, content: [{ type: "text", text: "Reconnect cancelled: explicit confirmation is required." }] }),
  );
}
