# Native Mac access

`routes.ts` exposes the existing private desktop bridge on loopback for the
sandboxed Mac App Store client. This is a desktop-only authorization grant,
separate from provider MCP OAuth. Without an account session in the app, a local human
consent page, a matching one-time consent cookie, one-time code and S256 PKCE
are required. An explicit foreign Origin is rejected; native browser sessions
may send an opaque Origin. The callback is fixed to
`granttap://desktop-auth`; there is no user-selected redirect. Pending consent
and codes expire after five minutes. A private file stores only token hashes,
up to eight active grants, expiring after 30 days. The app keeps its token in
its device-only Keychain and never shares it with a provider.
The fallback consent page is styled and localized by the loopback service;
the stylesheet has no script or external dependency. A Mac app signed in to a
GrantTap account uses `/desktop/account/authorize` instead of opening that page.
The consent CSP permits the `granttap:` form redirect so Chrome can return the
one-time code to the native app. A host-only CSP source does not match Chrome's
custom-scheme callback. The service still fixes the exact callback host, and
the native client validates that host, state and PKCE before accepting a grant.

`/desktop/invoke` requires that grant before parsing a bounded request. It can
invoke only the existing allowlisted desktop operations; inputs are still
validated by the private bridge and task/policy layers. It never grants a
provider broader MCP scope. The installer/runtime remains outside the sandbox.
`/desktop/account/link` uses the same native grant, verifies the app's fresh
account session with granttap.com, and stores a revocable machine credential
locally (on GrantTap's relay the Mac's first pairing QR may already have made
one, for an automatic account). It returns only the account and machine
identifiers. When this Mac is
already signed in to another GrantTap account (for example the automatic
account its pairing QR made), it asks granttap.com to sign the same machine in
to the app's account instead (`POST /api/account/machine/sign-in`): an
automatic account is merged into it, and from an account with a passkey or
login only this Mac moves. It keeps its machine id and token. An account
service without that endpoint keeps the earlier refusal.
`/desktop/account/grant` signs the Mac app in to this computer's account the way scanning its pairing QR
signs a phone in: with the native grant it returns the same one-time account grant (`mintPairingGrant`, 15
minutes, single use), which the app redeems with granttap.com (`pairing-grants/redeem`). 401 without the native
grant, 409 when this computer has no GrantTap sign-in.
`/desktop/account/authorize` exchanges the Mac app's account session for the
same scoped local grant. The relay verifies the account and existing machine
identity, or enrolls this Mac if it has not been linked. The account session
remains in the app Keychain; cross-origin browser requests cannot read it or
submit JSON to the loopback service.
Tests exercise real HTTP and Unix sockets, consent forgery rejection, PKCE,
one-use codes, expiration, restart and authenticated forwarding.

This runtime module is covered by the repository GrantTap Commercial Source License.
