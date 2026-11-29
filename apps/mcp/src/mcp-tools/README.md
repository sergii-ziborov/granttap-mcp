# MCP tools

The Personal MCP surface is an exact allowlist: `connection_status`, `sign_in`, `connect`,
`connect_with_passkey` (the deprecated name of `sign_in`, same handler, kept one more release), `reconnect`,
`remove_phones`, `set_runtime_auto_update`, `notify`, `ask_yes_no`, `ask`, `request_sign_in`, `offload_task`,
and `computer_load`. `connect` is QR first (`connect/account-first.ts`): an unpaired computer gets a one-time
QR on the card, signed in or not, and its scan pairs the phone and, with a GrantTap app that has QR sign-in,
signs in with no passkey (the QR's sealed mailbox carries a one-time account grant, see
[account-pairing](../../../bridge/src/account-pairing/README.md)); a paired computer on GrantTap's relay that
is not signed in, or was signed out, gets an automatic account and a reconnect QR; a paired computer that is
signed in gets the card. When the account service gives the QR no grant and this computer is not signed in,
`connect` also returns the sign-in page (`passkeyUrl`). `reconnect` shows a new QR after the person confirms,
and its scan signs in the same way. `sign_in` is optional: the granttap.com page that gives this computer's
automatic account its first passkey or login, or signs it in to an existing account (an automatic account is
merged into it); with an older GrantTap app it is how this computer signs in. `request_sign_in` is unrelated
to GrantTap's own account: it signs the person in to an outside service on the phone. When a tool has no
relay link, `interaction/answers.ts` says why from this computer's
[account-link state](../../../bridge/src/account-link-state/README.md) (not signed in or signed out, with the QR
that signs it in, or not covered by the subscription) before it says not connected or relay unreachable. `connect/account-recovery.ts` starts the
account poller in the MCP service and in each chat's stdio server, under the computer's one poller lease. Context compilation belongs
inside Project Mesh, not as extra tools. `relay.ts` owns one shared encrypted relay connection
and the durable question lifecycle. `ask` and `ask_yes_no` mark their cards
`questionDecline: decline-v1`; a phone reply carrying that marker ends the wait at once with
`status: declined`, which is neither an answer nor a refusal, and its text never reaches the
agent. An answer that arrived first stands. `remove_phones` asks without the marker, so its
consent can only be yes, no or silence. Machine setup, custom relay selection, and
pairing reset remains an explicit CLI operation. The narrower `reconnect` MCP
tool can replace only the current pairing, is declared destructive, and requires
explicit confirmation before it creates a new one-time QR.

`mesh-resource.ts` publishes the Mesh resources for that same surface, and
`notify` may alternatively carry one bounded task-scoped Mesh event. Neither
adds another public tool.

Both are caller-scoped. `granttap://mesh/current` returns no Project data;
`granttap://mesh/{capability}` returns only the calling execution's Project,
Task, owners, claims, dependencies, and relevant events. A `notify` Mesh event
is published for the session its provider hook attributed, never for a session
the model named, and ownership-transfer event types are refused outright.
Codex records allowed calls in its trusted `PreToolUse` hook, because normally
allowed MCP calls need not emit `PermissionRequest`. Governed requests retain
the permission hook's attribution after their decision. Untrusted or disabled
native hooks cannot establish a caller scope.

Which chat started a server — Claude Code's and Grok Build's environment, a Codex CLI chat's open
rollout — is decided in [`../chat-identity`](../chat-identity/README.md); `connection_status` is
attributed by the same hooks for a server shared between chats, as Cursor's is.

`mesh-tools.ts`, `mesh-actions.ts`, and `mesh-relay.ts` serve the separate scoped
server started by `granttap internal mesh-mcp` for a connected Grok Bot endpoint.
It exposes only the twelve task-scoped Mesh operations, re-authorizes endpoint,
credential, policy revision, expiry, actor, Project scope, and operation on every
call, and can never create invites, expand scope, change the relay, or reach
`setup`.

License: this module is distributed under the GrantTap Commercial Source License
in the repository-root `LICENSE` file.

`sign-in/` owns `request_sign_in`: `index.ts` registers the tool, `pending.ts`
binds one request to its id, room, recipients and chat and takes one result,
and `callback-replay.ts` delivers the browser's loopback redirect to the port
that request declared. A session's relay link is held while a sign-in waits.
Tests live in `sign-in/tests/`.

The connection center lives in `../connection-center`. Status requests are
read-only. Saved pairing, a connected relay socket, and recent encrypted phone
activity are separate observations. Only explicit connect/reconnect requests
create codes; transfer material is carried in UI metadata and a user-facing QR.

`phones/` owns `remove_phones`: `removal.ts` picks phones by `notSeenForDays` (never the phone heard from most
recently, the same rule that marks phones `stale` in `connection_status`) and/or ids or six-character
labels from `connection_status`, asks the person with the same yes/no question `ask_yes_no` sends, and
removes nothing on no or silence. After a yes it reads the pairing again and keeps the phone that answered,
any phone heard from while the question was open, and the last phone. Removal goes through
`../../bridge/src/paired-phones`. The tool is declared destructive. Tests live in `phones/tests/`.

`set_runtime_auto_update` saves the user’s computer-wide runtime update choice
from the connection card. It preserves pairing and capability policy, and cannot
override a service-level disable. Status exposes the confirmed setting.

`workstation/` owns `computer_load`: it reads the phone's computer screen data from
`apps/bridge/src/workstation` (load, the last space summary, its settings) and with
`scan: true` measures again first. It only reads and is declared read-only and idempotent.
