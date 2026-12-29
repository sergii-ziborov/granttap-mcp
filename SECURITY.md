# Security policy

## Reporting a vulnerability

Use GitHub's private
[security advisory form](https://github.com/sergii-ziborov/granttap-mcp/security/advisories/new).
For urgent coordination, contact `sergii.ziborov@gmail.com`.

Do not open a public issue containing pairing tokens, device keys, room IDs,
real prompts, command payloads, APNs tokens, local configuration, or a working
exploit. Use synthetic data and include the affected package version or commit.

## Local secrets

Pairing state belongs in `~/.granttap/`. It must never be committed, attached
to an issue, or printed in logs. The active secret classes are endpoint NaCl
keys, per-task keys, the one-time pairing transfer key, and the random room
credential used for authenticated WebSocket and APNs registration.

This computer's GrantTap account sign-in is a machine token in
`account-link.json`, sent only to GrantTap's account service over HTTPS
(granttap.com, or the test site `GRANTTAP_WEBSITE_ORIGIN` names): to answer phones
signing in with the account, to obtain relay admission, to mint pairing
grants, and to prove this computer on its own sign-in page (header
`X-GrantTap-Machine`, sent only with the request this computer publishes for
itself). It never enters MCP output or logs. `account-link-status.json` (the last
answer: ok, revoked, not covered, unreachable) and `account-poller-lease.json`
(which local process answers phones) are owner-only and hold no credential, only
a short fingerprint of the sign-in and a process id.

On GrantTap's relay, before a computer with no working sign-in shows a pairing
QR, it tries to create an *automatic account* for itself, with no passkey and no
password: one unauthenticated call, `POST /api/account/machines/automatic`,
accepted only from native clients (no browser `Origin` or `Sec-Fetch-Site`) and
rate limited per network address and overall. The machine token it returns is
saved like any other, marked `"automatic": true`. A computer whose sign-in was
revoked gets a fresh automatic account the same way. If that fails (the rate
limit, an older account service, no answer), the QR still pairs but carries no
account grant; a later QR, or the sign-in page below, signs the computer in. An
automatic account holds no app purchase, so GrantTap's
relay refuses it until a phone with the purchased app joins it or it is moved
into an account that holds the purchase. Automatic accounts with no credential, no purchase, no live session
and no computer seen for 30 days are deleted. With your own relay no account is
created.

**The account grant in the QR.** A pairing QR for GrantTap's relay carries a
one-time account grant inside the sealed mailbox payload, never in the visible
`granttap://pair-v2` link and never in `phone.pairing.json`. The computer mints
it with its machine token. granttap.com stores only its hash; it lives 15
minutes, like the QR, works once, and at most five are open per computer.
Whoever opens the mailbox first, which is whoever scans the QR, can redeem it,
and the account follows from the phone's session and whether each side's
account is automatic (no passkey and no password):

- phone not signed in: the phone is signed in to the computer's account;
- the same account: nothing changes;
- the computer's account is automatic: the computer moves to the phone's
  account. Its automatic account is merged there only when it holds nothing but
  this computer; one that also holds another computer, a live session, a
  purchase, a tester grant, a sign-in token or a web key stays where it is, so a
  person who scans a QR they saw never receives the owner's other devices or
  purchase;
- the phone's account is automatic and the computer's is not: when the
  phone's account holds nothing but this phone, it is merged into the
  computer's. When it also holds a computer or a purchase, the account service
  answers `409 sign_in_to_merge` and nothing changes: whoever scans a QR they
  saw must not bring their devices into the owner's account. Signing in to the
  computer's account on the phone with its passkey or login brings everything
  along;
- both have a passkey or login and differ: nothing changes, and the grant stays
  unused until it expires.

Only a full phone session can join accounts: a delegated session or a sign-in
token is refused (`full_session_required`). An expired or used grant, or one
from a computer since removed from its account, is refused. A refused
redemption, including `sign_in_to_merge` and `different_account`, changes no
account, leaves the grant usable until it expires and leaves the pairing in
place. Only a GrantTap app with QR sign-in redeems the grant; an
older app ignores it, and the scan only pairs.
Show the QR only to the person at this computer: on GrantTap's relay, scanning
it signs that person's phone in to this computer's account, or this computer in
to theirs. The QR a phone makes to
add another iPhone or iPad carries each linked computer's grant the same way, so
show it only to your own device.

A phone session made from a grant into an account that has a passkey or login
is delegated: it cannot add or replace credentials, issue device invites,
approve browser QR sign-ins or read the web key, so a computer's machine token
can never hand out full control of such an account. Into an automatic account
the session is full, since there is nothing yet to protect. When that account
gets its first passkey or login, the same transaction makes every session it
issued while it had none delegated, signs out a session that never recorded its
device and a browser signed in by QR, and drops its sign-in tokens, device
invites and browser QR sign-in requests; the session made with the new passkey
or login is then its only full one.

A merge only ever folds an automatic account away, or moves a single computer.
A QR scan or a machine token never merges an account that has a passkey or
login. Entering the passkey or login of account X on a device that is in
another such account Y moves only that device to X; Y keeps its other devices.
A merge moves the automatic account's computers (same machine identity and
token), phones and subscriptions to the target, drops its web key, and records
its id as an alias, so an Apple purchase made under it stays valid. Into an
account with a passkey or login, the same boundary applies to what moves: moved
phone sessions become delegated, sessions without device details and browsers
signed in by QR are signed out, and open sign-in tokens, device invites and
browser QR sign-in requests are dropped. A computer notices the move on its next
account check and rewrites `account-link.json` with the new account; its token
does not change.

The sign-in page a computer offers (`granttap.com/connect#request=…`, from
`sign_in`, `granttap sign-in`, or `connect` when its QR carries no sign-in) is
optional: it gives this computer's automatic account its first passkey or
login, or signs this computer in to an existing account; with an older GrantTap
app that cannot sign in by QR, it is how this computer signs in. It works
once, for 15 minutes, and whoever confirms it with their passkey or login signs
this computer in to their account (its automatic account goes along when it holds nothing but this computer; otherwise this computer moves alone);
share it only with the person at this computer. The page merges, moves or adds
a credential only for the computer that proved itself with its machine token
when it published the page; a page published by anyone else for this
computer's id can do none of that.

Provider credentials remain in each provider's own local authentication flow.
GrantTap does not send them to the relay.

If the background monitor hangs, the [runtime watchdog](apps/bridge/src/runtime-watchdog/README.md)
sends the site a fault report holding only the fault kind, duration, restart count,
GrantTap and Node versions, platform and architecture. It never holds a prompt, path,
room, key or computer name. `GRANTTAP_DISABLE_FAULT_REPORTS=1` turns sending off.

Installed Claude Code, Codex, and Cursor hooks deny direct agent tool calls
that name GrantTap's local pairing, key, or policy files, including calls that
would otherwise be auto-accepted or run in provider bypass mode. The denial
covers the config directory itself, any glob over it, and every file not on a
short access-mode list, so a file added later is protected the day it appears.
Only helper logs and bounded runtime diagnostics are agent-readable, and they
remain read-only. Raw Mesh state and hook-attribution records are never exposed
to agent tools; `workspaces/` and `worktrees/` remain normal editable agent
workspace. The guard denies only what it positively recognised as a path into
that directory, and a fault inside the guard itself is printed and allowed
through instead of blocking every tool call on the machine: an outage of every
agent is a worse failure than the file it was watching. This is
best-effort self-protection, not an operating-system security boundary: a
process running as the same macOS user can use an unobserved tool, shell
obfuscation, or direct filesystem access outside those hooks. Protect the user
account and disk; use a trusted terminal for intentional maintenance. Moving
remaining local secret material into Keychain is the stronger future boundary.

## Cryptographic boundary

- Every computer pairing is generated locally with unique Curve25519 keys.
- Pairing handoff uses an opaque 128-bit mailbox ID and an independent 256-bit
  transfer key. The relay receives the mailbox ID and ciphertext, not the key.
  The one-time account grant travels inside that ciphertext and is redeemed only
  with granttap.com over HTTPS; no account hand-off goes through the relay room.
- Each attached task has an independent 256-bit task key. One task key cannot
  decrypt another task.
- Project Mesh snapshots have independent project keys. Cross-computer events
  remain under their Task key, and a linked destination receives either key
  only through an explicit phone-mediated route.
- Task keys travel only inside the authenticated device channel and are stored
  in device-protected storage.
- Native phone/watch payloads remain authenticated ciphertext across the
  network, Cloudflare, Durable Objects, and the offline queue.
- APNs is a neutral wake. It contains no prompt, task title, command, path,
  task/request/delivery ID, or task ciphertext.
- MCP audience annotations are not a cryptographic model-provider boundary.
  Use CLI `granttap connect` when the model provider itself is in the threat
  model.

Cloudflare can observe operational metadata required to run the relay: opaque
room/mailbox IDs, routing role, IP address, timing, expiry, ciphertext size, and
APNs token/environment. It cannot decrypt task content from those fields.

The honest endpoint limit remains: a compromised device can read the tasks
whose independent keys were granted to it. The protection is against relay,
database/network compromise, other pairings, and disclosure of a different
task key—not against an endpoint already authorized for that task.

Project Mesh reads and writes are scoped to one execution. The MCP server
cannot see which agent called it, so the provider hook — which runs inside the
session and receives the exact arguments — records a single-use attribution for
that call, and the runtime publishes the event for that session only. A model
that learned another execution's session id, Project, or Task cannot publish in
its name, and the unscoped `granttap://mesh/current` URI carries no Project
data at all. The opaque capability returned to an attributed caller names one
Project, Task, session and provider, expires, and never authorizes ownership
transfer.

Task Capsules are strict, bounded schemas containing goal, explicit status,
repository/commit facts, changed-file names, tests, dependencies, claims,
remaining work, and explicit decisions. Unknown fields are rejected; hidden
reasoning and transcript replication are outside the contract. Handoff
acceptance includes a SHA-256 receipt over a canonical capsule and the source,
target, Task identity, and acceptance time. Stale claims expire, replayed event
IDs are ignored, and destination routing is explicit.

Repository remotes included in Project snapshots are reduced to lowercase
host/path form. Userinfo, passwords or tokens, query strings, fragments, and
local-path remotes are never persisted as `baseRemote`.

## Runtime controls

Provider hooks enforce policy on the computer. Global provider deny always
wins. If a provider cannot deterministically block a capability, GrantTap must
report the observation as read-only instead of implying enforcement.

`setup` is CLI-only because it writes local provider configuration and installs
background services. The public MCP server can only connect an existing or new
phone pairing (on GrantTap's relay a new pairing also creates this computer's
automatic account when it has none, and mints the QR's account grant), offer the
optional passkey or login page, remove phones the person confirms, notify, and
ask bounded questions; it cannot reconfigure the machine or select a custom
relay.

A phone key stays authorized until someone removes it. The phone app removes phones from **Devices → a
computer → Phones**; `remove_phones` lets an agent ask, and removes nothing until the person answers yes on a
phone, never the phone that answered, any phone heard from while the question was open, or the last phone.
Every relay link rereads the pairing file before each send and each received message, so a removed key gets
no new ciphertext at once. Ciphertext the relay already holds for it, such as a bounded read cache, is not
recalled. At the 17-phone limit only an added phone idle for 24 hours gives its place to a new one.

`request_sign_in` sends an https page to the phone and may deliver one loopback
redirect back. That delivery is a single `GET` to `127.0.0.1` or `::1` on the
port the pending request declared, made once, only while the request waits, and
only for a result from a phone the request was sealed for. The path and query
are bounded printable ASCII starting with `/`; redirects are not followed and
no response header or body is returned or logged. The agent learns the outcome
and a status code, never a cookie, token, or the redirect's query.

A Grok Bot endpoint is a separate scoped identity. Its one-time invite is
created only on the iPhone, stored on the relay as ciphertext, redeemed only by
the trusted `granttap mesh connect` CLI, and written to disk with `0600`
permissions. Its MCP server exposes only task-scoped Mesh operations bound to
one credential: every call re-checks endpoint, credential, policy revision,
expiry, actor, Project scope, and operation, and a revoked or disabled endpoint
fails closed. Invite creation, actor enablement, Project scope, and revocation
stay in the iPhone UI and the trusted CLI, never in a model-callable tool.

## Local helper installation

The background helper is a user LaunchAgent, and `launchctl bootstrap` replaces
whatever job already holds that label. GrantTap therefore refuses to load a
LaunchAgent whose plist lives under the operating system's temporary directory:
a test, probe, or agent run with a temporary `HOME` must never evict the
installed helper and leave launchd restarting a program whose files were already
cleaned up. Only `GRANTTAP_TEST_FAKE_LAUNCHCTL=1`, which states that `launchctl`
on `PATH` is a stub, lifts that refusal.


Relay vulnerabilities should be reported through the
[GrantTap relay advisory form](https://github.com/sergii-ziborov/granttap-relay/security/advisories/new).
