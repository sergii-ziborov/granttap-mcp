/**
 * Loopback OAuth 2.1 provider for Codex and Cursor MCP authorization.
 *
 * Authorize means: confirm this Mac's GrantTap pairing for a client (issue a
 * bearer token). E2EE keys stay in ~/.granttap — OAuth does not replace pair.
 */
import { randomBytes, randomUUID } from "node:crypto";
import type { Response } from "express";
import {
  InvalidGrantError,
  InvalidScopeError,
  InvalidTargetError,
  InvalidTokenError,
} from "@modelcontextprotocol/sdk/server/auth/errors.js";
import type {
  AuthorizationParams,
  OAuthServerProvider,
} from "@modelcontextprotocol/sdk/server/auth/provider.js";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import type {
  OAuthClientInformationFull,
  OAuthTokens,
} from "@modelcontextprotocol/sdk/shared/auth.js";
import { isMachineConfigured } from "./status/pairing-status";
import { buildConnectSnapshot } from "./oauth/session/connect-snapshot";
import { loadPending, PENDING_TTL_MS, savePending, type PendingAuth } from "./oauth/consent/pending";
import { GrantTapClientsStore, loadOAuthStore, saveOAuthStore } from "./oauth/session/store";
import { wakePairingRoomAfterApprove } from "./oauth/consent/after-consent";
import {
  publishConnectRequestRetry,
  watchConnectDecision,
  websiteOrigin,
} from "./oauth/consent/website-session";
import type { ConsentMethod } from "./oauth/consent/website-session";

type StoredCode = {
  clientId: string;
  params: AuthorizationParams;
  expiresAt: number;
};
type CompletedConsent = {
  approve: boolean;
  method: ConsentMethod;
  redirectUrl: string;
  expiresAt: number;
};
const CODE_TTL_MS = 5 * 60_000;
const TOKEN_TTL_MS = 30 * 24 * 60 * 60_000; // 30 days
export { GrantTapClientsStore } from "./oauth/session/store";

export class GrantTapOAuthProvider implements OAuthServerProvider {
  readonly clientsStore = new GrantTapClientsStore();
  private readonly pending = loadPending();
  private readonly codes = new Map<string, StoredCode>();
  private readonly completed = new Map<string, CompletedConsent>();

  constructor(private readonly expectedResource?: string) {}

  /** Begin auth: stash params; the website reads only the opaque request id. */
  createPending(client: OAuthClientInformationFull, params: AuthorizationParams): string {
    this.gcPending();
    const id = randomUUID();
    this.pending.set(id, { client, params, createdAt: Date.now(),
      requestSecret: randomBytes(32).toString("base64url") });
    savePending(this.pending);
    return id;
  }

  getPending(id: string): PendingAuth | undefined {
    const entry = this.pending.get(id) ?? loadPending().get(id);
    if (!entry) return undefined;
    if (Date.now() - entry.createdAt > PENDING_TTL_MS) {
      this.pending.delete(id);
      savePending(this.pending);
      return undefined;
    }
    this.pending.set(id, entry);
    return entry;
  }

  async authorize(
    client: OAuthClientInformationFull,
    params: AuthorizationParams,
    res: Response,
  ): Promise<void> {
    // redirect_uri already validated by the SDK authorization handler.
    const scopes = params.scopes?.length ? params.scopes : ["mcp:tools"];
    if (scopes.some((scope) => scope !== "mcp:tools")) {
      throw new InvalidScopeError("GrantTap supports only the mcp:tools scope");
    }
    if (this.expectedResource && params.resource
        && params.resource.href !== this.expectedResource) {
      throw new InvalidTargetError("The requested resource is not this GrantTap MCP endpoint");
    }
    const normalizedParams: AuthorizationParams = {
      ...params,
      scopes,
      resource: this.expectedResource ? new URL(this.expectedResource) : params.resource,
    };
    const pendingId = this.createPending(client, normalizedParams);
    const origin = websiteOrigin();
    const headers = {
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
    };
    // Always open granttap.com/connect. A paired Mac still shows devices,
    // Reconnect, and Add another — the coding-app callback waits for Approve
    // or a fresh QR scan. Never await the website here: a hung publish left a
    // blank 127.0.0.1:17342/authorize tab.
    res.set(headers);
    const website = new URL(`${origin ?? "https://granttap.com"}/connect`);
    website.hash = new URLSearchParams({ request: pendingId }).toString();
    res.redirect(302, website.href);
    if (origin) {
      const snapshot = () => buildConnectSnapshot(client.client_name);
      watchConnectDecision(origin, pendingId, snapshot, (approve, method) =>
        this.completeConsent(pendingId, approve, method),
        { requestSecret: this.getPending(pendingId)?.requestSecret });
      void publishConnectRequestRetry(origin, pendingId, snapshot(), 3,
        this.getPending(pendingId)?.requestSecret);
    }
  }

  /** Helper restart used to drop in-memory watchers while pending ids stayed on disk. */
  resumeConnectWatches(): void {
    const origin = websiteOrigin();
    if (!origin) return;
    for (const pendingId of this.pending.keys()) {
      const snapshot = () =>
        buildConnectSnapshot(this.getPending(pendingId)?.client.client_name);
      watchConnectDecision(origin, pendingId, snapshot, (approve, method) =>
        this.completeConsent(pendingId, approve, method),
        { requestSecret: this.getPending(pendingId)?.requestSecret });
      void publishConnectRequestRetry(origin, pendingId, snapshot(), 3,
        this.getPending(pendingId)?.requestSecret);
    }
  }

  /** Complete consent: issue code and redirect to the requesting MCP client. */
  completeConsent(pendingId: string, approve: boolean,
                  method: ConsentMethod = "phone"): { redirectUrl: string } {
    const remembered = this.completed.get(pendingId);
    if (remembered && remembered.expiresAt > Date.now()
        && remembered.approve === approve && remembered.method === method) {
      return { redirectUrl: remembered.redirectUrl };
    }
    const pending = this.getPending(pendingId);
    if (!pending) throw new Error("Authorization request expired. Start authorization again from your MCP client.");

    const target = new URL(pending.params.redirectUri);
    if (!approve) {
      this.pending.delete(pendingId);
      savePending(this.pending);
      target.searchParams.set("error", "access_denied");
      if (pending.params.state) target.searchParams.set("state", pending.params.state);
      const redirectUrl = target.toString();
      this.completed.set(pendingId, {
        approve: false,
        method,
        redirectUrl,
        expiresAt: Date.now() + CODE_TTL_MS,
      });
      return { redirectUrl };
    }
    if (method !== "passkey" && !isMachineConfigured()) {
      throw new Error("GrantTap is not connected on this computer yet. Show its pairing QR (granttap phone add, or Add a phone on the GrantTap card) and scan it with GrantTap on your phone: the scan pairs the phone and, with a GrantTap app that has QR sign-in, signs this computer in. A passkey or login is optional.");
    }

    this.pending.delete(pendingId);
    savePending(this.pending);
    const code = randomUUID();
    this.codes.set(code, {
      clientId: pending.client.client_id,
      params: pending.params,
      expiresAt: Date.now() + CODE_TTL_MS,
    });
    target.searchParams.set("code", code);
    if (pending.params.state) target.searchParams.set("state", pending.params.state);
    if (isMachineConfigured()) wakePairingRoomAfterApprove(true);
    const redirectUrl = target.toString();
    this.completed.set(pendingId, {
      approve: true,
      method,
      redirectUrl,
      expiresAt: Date.now() + CODE_TTL_MS,
    });
    return { redirectUrl };
  }

  async challengeForAuthorizationCode(
    client: OAuthClientInformationFull,
    authorizationCode: string,
  ): Promise<string> {
    const data = this.codes.get(authorizationCode);
    if (!data || data.expiresAt < Date.now()) {
      if (data) this.codes.delete(authorizationCode);
      throw new InvalidGrantError("Invalid or expired authorization code");
    }
    if (data.clientId !== client.client_id) {
      throw new InvalidGrantError("Authorization code client mismatch");
    }
    return data.params.codeChallenge;
  }

  async exchangeAuthorizationCode(
    client: OAuthClientInformationFull,
    authorizationCode: string,
    _codeVerifier?: string,
    redirectUri?: string,
    resource?: URL,
  ): Promise<OAuthTokens> {
    const data = this.codes.get(authorizationCode);
    if (!data || data.expiresAt < Date.now()) {
      if (data) this.codes.delete(authorizationCode);
      throw new InvalidGrantError("Invalid or expired authorization code");
    }
    if (data.clientId !== client.client_id) {
      throw new InvalidGrantError("Authorization code client mismatch");
    }
    if (redirectUri && redirectUri !== data.params.redirectUri) {
      throw new InvalidGrantError("Authorization code redirect URI mismatch");
    }
    if (resource && resource.href !== data.params.resource?.href) {
      throw new InvalidTargetError("Authorization code resource mismatch");
    }
    this.codes.delete(authorizationCode);

    const token = randomUUID();
    const expiresAt = Date.now() + TOKEN_TTL_MS;
    const store = loadOAuthStore();
    store.tokens[token] = {
      clientId: client.client_id,
      scopes: data.params.scopes ?? ["mcp:tools"],
      expiresAt,
      resource: data.params.resource?.href,
    };
    saveOAuthStore(store);

    return {
      access_token: token,
      token_type: "bearer",
      expires_in: Math.floor(TOKEN_TTL_MS / 1000),
      scope: (data.params.scopes ?? ["mcp:tools"]).join(" "),
    };
  }

  async exchangeRefreshToken(): Promise<OAuthTokens> {
    throw new Error("Refresh tokens are not issued by GrantTap local OAuth");
  }

  async verifyAccessToken(token: string): Promise<AuthInfo> {
    const store = loadOAuthStore();
    const data = store.tokens[token];
    if (!data) throw new InvalidTokenError("Invalid or expired token");
    if (data.expiresAt < Date.now()) {
      delete store.tokens[token];
      saveOAuthStore(store);
      throw new InvalidTokenError("Invalid or expired token");
    }
    if (this.expectedResource && data.resource !== this.expectedResource) {
      throw new InvalidTokenError("Token was issued for another resource");
    }
    return {
      token,
      clientId: data.clientId,
      scopes: data.scopes,
      expiresAt: Math.floor(data.expiresAt / 1000),
      resource: data.resource ? new URL(data.resource) : undefined,
    };
  }

  async revokeToken(
    client: OAuthClientInformationFull,
    request: { token: string },
  ): Promise<void> {
    const store = loadOAuthStore();
    if (store.tokens[request.token]?.clientId === client.client_id) {
      delete store.tokens[request.token];
      saveOAuthStore(store);
    }
  }

  private gcPending(): void {
    const now = Date.now();
    let changed = false;
    for (const [id, entry] of this.pending) {
      if (now - entry.createdAt > PENDING_TTL_MS) {
        this.pending.delete(id);
        changed = true;
      }
    }
    if (changed) savePending(this.pending);
    for (const [id, entry] of this.completed) {
      if (now > entry.expiresAt) this.completed.delete(id);
    }
  }
}
