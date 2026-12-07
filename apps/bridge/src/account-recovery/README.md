# Account recovery

`link.ts` persists this computer's account machine credential in its private
GrantTap config directory. The first pairing QR on GrantTap's relay makes it,
as an automatic account; a passkey or login sign-in makes it too. It carries
`"automatic": true` while its account
is an automatic one (no passkey, no password; see
[account pairing](../account-pairing/README.md)). The Mac app can enroll through its existing
authorized loopback connection; the provider MCP consent flow can enroll after
a verified passkey assertion. When this computer is signed in to another
account, `enroll.ts` asks `POST /api/account/machine/sign-in` with its machine
token and the app's session: the machine keeps its id and token and moves to
the app's account (its automatic account goes along when it holds nothing but this computer; otherwise this computer moves alone). An account service
without that endpoint (404) keeps the old refusal; a machine token GrantTap
no longer accepts (401) registers this computer anew. `phone-link.ts` accepts a legacy QR room's
machine-scoped credential only when it matches the Mac's existing account
machine, or when the Mac has no account machine yet. It cannot revoke or
replace a machine already enrolled in an account. The Mac verifies the credential
against the account service before saving and never receives the phone's
account session token. The credential lets
`poller.ts` answer
short-lived, account-authorized phone requests. The poller runs in every GrantTap process on the computer
(the monitor, the local MCP service, a chat's MCP server), and the lease in [`lease/`](lease/README.md)
lets exactly one of them poll, so a phone is answered whenever any of them runs and never twice. Each
poll's answer is this computer's [account-link state](../account-link-state/README.md): 200 confirms the
sign-in, 401 means GrantTap no longer accepts it; an answer to a token that another sign-in replaced
while the poll ran is dropped. The answer also names the machine's account
(`accountId`, `automatic`): when a phone scan or a merge moved this computer, the poll follows it at
once. An account service whose answer names no account gets an identity check every sixth poll
instead. The processes that relay to phones hear of a new phone
key after its offer was posted: the monitor adds it to its running link, the MCP service and a chat's
server restart the monitor and their own link. For a new phone `offer.ts` makes a
controller key in the current room and seals its pairing half to the phone's
ephemeral public key. A phone refreshing a saved pairing uses its authorized key
for the request. The computer signs and encrypts the route with the existing
machine key. That refresh consumes no additional phone slot and does not restart
the monitor. The website receives public request keys and encrypted offers.

When this computer cannot admit the phone, `refusal.ts` tells it why instead of
leaving it to time out. In place of the offer the poller posts, once per request,
a refusal sealed exactly as an offer is (`{senderPublicKey, nonce, box}` to the
request's phone key, under the phone's 8192-byte limit):

```json
{ "schema": "granttap.account-refusal.v1", "requestId": "…", "machineId": "…",
  "reason": "phone_limit", "phones": 17 }
```

`reason` is `phone_limit` (every place is held by a phone used in the last day,
the first pairing or an open QR; `phones` is how many this computer accepts),
`pairing_incomplete` (a pairing file without its parked phone half), or
`unavailable` (any other local failure). No refusal is sent for a request that
is malformed or expired, for a pairing lock another process holds, or when the
account server cannot be reached: those keep their sealed answer and are tried
again on the next poll. A phone that only knows offers fails to open a refusal
and gives up. Each request that cannot be answered writes one helper-log line,
`[account] could not answer a phone's account sign-in: <reason>`, ending in
`(telling the phone: <reason>)` when a refusal goes out, whatever the number of
polls.

On GrantTap's relay the pairing QR also carries a one-time account grant (see
[account pairing](../account-pairing/README.md)); a passkey or login
authenticates the account on granttap.com; an ephemeral phone public key
encrypts the pairing offer end to end. A phone removed from this computer that
is still signed in to its account is answered here like any other and comes
back with a new key: signing it out under Devices stops that.

This runtime module is covered by the repository GrantTap Commercial Source License.
