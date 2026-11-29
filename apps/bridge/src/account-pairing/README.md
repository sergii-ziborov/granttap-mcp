# Account pairing

A pairing QR also signs devices in: scanning it puts the phone and this computer in one GrantTap account.
This module is the computer's half. All of it goes over HTTPS to the account service (granttap.com, or
`GRANTTAP_WEBSITE_ORIGIN`); nothing goes through the relay room, which an unsigned computer cannot join.

| Function | What it does |
| --- | --- |
| `ensureComputerAccount({ relayUrl?, origin?, request?, name?, signal? })` | Before a QR for GrantTap's relay: keeps a working sign-in (`existing`), or, when there is none or GrantTap signed it out, creates an *automatic account* for this computer with `POST /api/account/machines/automatic {name}` and saves it as any sign-in (`account-link.json`, plus `"automatic": true`) (`created`). `skipped` for an own relay or when there is no account service (tests); `unavailable` with a `reason` when none could be made. Without `relayUrl` it uses the relay this computer connects to: the saved pairing's after the device network's routing, or, with no pairing, GrantTap's only in managed mode, so a direct or self-hosted network never asks the account service. |
| `mintPairingGrant({ origin?, request?, signal? })` | `POST /api/account/machine/pairing-grants` with the machine token: the one-time grant (15 minutes, single use) that rides in the sealed mailbox payload as `account: { v: 1, origin, grant, expiresAt, machineId, automatic }`. Null with no sign-in, an older service (404), no answer, or a sign-out (401, kept as the `revoked` state). |
| `prepareQrAccount(relayUrl, { origin?, request?, timeoutMs? })` | Both of the above for one QR, within 10 seconds in all. When the mint finds a sign-in GrantTap revoked that no check had noticed yet, it makes a fresh automatic account and mints once more, within the same limit. `createOneTimePairing` calls it before sealing, with the relay after routing (`applyNetworkRoute`), and returns `account: { state, grant, reason? }` (`reason` for `unavailable`). |
| `followAccountMove({ origin?, request? })` | One identity check (`GET /api/account/machine/identity`). When the service says this machine now belongs to another account (a scan joined it to the phone's account, or a merge), `account-link.json` keeps the machine id and token and takes the new account id and `automatic`. Returns the account-link state plus `moved`, `accountId`, `automatic`. |
| `awaitQrScan({ httpBase, mailboxId, expiresAt? }, { follow?, onScanned?, followMs?, pollMs?, signal? })` | For a CLI that shows a QR and waits: watches the mailbox claim (`HEAD /pair/<id>`, as `/oauth/pairing` does), calls `onScanned` at once, then follows the account for up to `followMs` (two minutes by default; the terminal uses 20 seconds). `follow: false` (a QR with no grant, such as an own relay's) never asks the account service. Resolves `{ scanned, moved, accountId? }`. A credentialed account never moves on a scan, so it answers after one check. `moved: false` says nothing about what the phone did with the grant: joined, refused (`different_account`), or an older app that ignores it. |

The grant is only in the copy sealed into the relay mailbox: never in `phone.pairing.json`, the returned
`phoneCfg`, the `granttap://pair-v2` URI or the manual code. Whoever opens the mailbox first (the
scanning phone) gets it, exactly like the pairing keys. Old phone apps ignore the field.

Only GrantTap's managed relay (`usesManagedRelay`) leads to an automatic account; admission still fails
closed for a computer without a sign-in. Nothing here throws to its caller: a failure is a state or null
and one helper-log line, `[account] could not create an automatic GrantTap account for this computer: …`
or `[account] this QR carries no account sign-in: …`. A new account logs `[account] this computer is
signed in to a new automatic GrantTap account (no passkey); scanning its QR with GrantTap moves it into
the phone's account`; a move logs `[account] this computer moved to GrantTap account <first 8>… (joined
by a phone scan or a merge)` once, whichever process saw it.

Tests: `tests/` (automatic accounts, grants, the QR step and its time limit, moves and the scan wait).

This runtime module is covered by the repository GrantTap Commercial Source License.
