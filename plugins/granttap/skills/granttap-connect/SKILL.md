---
name: granttap-connect
description: The agent connects this computer to GrantTap. Use when work needs pairing or the user asks to connect, pair, sign in, or repair.
---

# GrantTap connect

The person does not pair in chat. You connect this computer by calling tools.
This is the same on Cursor, Codex, and Claude Code.

## Chat (you)

1. Call `connection_status`. Read `accountLink.state` and whether a phone is
   paired.
2. No phone paired yet: call `connect`. It puts a one-time QR on the connection
   card. Tell the person to scan it with GrantTap on the iPhone (Devices → Add a
   device (Scan QR)). On GrantTap's relay the scan pairs the phone and, with a
   GrantTap app that has QR sign-in, signs in with no passkey: this computer
   joins the phone's GrantTap account, the phone joins this computer's, or both
   share the automatic account this computer created. With an older GrantTap
   app the scan only pairs; then call `sign_in` so the person signs this
   computer in with their passkey or login. With their own relay the scan only
   pairs.
3. Paired on GrantTap's relay, but not signed in (`none`) or signed out
   (`revoked`), or a tool said so: call `connect` too. It gives this computer an
   automatic account and puts a reconnect QR on the card; the person scans it
   with GrantTap. When the QR carries no sign-in, `connect` also returns a
   `passkeyUrl` sign-in page: give it to the person.
4. Signed in (`ok`) and paired, or paired on their own relay: nothing to do. A
   phone signed in to the same account also links this computer by itself.
5. `seat_limit` or `no_subscription`: signing in again does not help. Say this
   computer is not covered by a subscription and point to GrantTap →
   Subscription or Managed computers (granttap.com/account#managed-computers).
   An automatic account has no subscription: the person can subscribe on the
   phone, or scan this computer's QR with a phone signed in to their subscribed
   account, which moves this computer there (`reconnect`, after they confirm).
6. A passkey or login is optional. Call `sign_in` only when the person asks for
   one (the card offers it for an automatic account). Give them the returned
   `passkeyUrl`: on that granttap.com page they give this computer's automatic
   account its first passkey or login, or sign it in to an account they already
   have (its automatic account goes along when it holds nothing but this computer; otherwise this computer moves alone). The link works once, for 15 minutes;
   show it only to that person.
7. If the host asks to authorize the MCP client, complete that host flow.
8. Never print a pairing URI, manual token, or QR in chat, and never ask for
   the passkey or password itself. Show the QR only to the person at this
   computer: its scan signs a phone in to this computer's account.

If the host cannot call tools from the connection card, tell the person to run
`granttap phone add` in their own terminal, or `granttap phone reconnect` for
the same phone. It prints the QR, waits for the scan, says when the phone
scanned it, and says whether this computer moved into the phone's account (what
the phone did with the grant shows in GrantTap on the phone). These commands
refuse redirected output so the QR
cannot enter agent logs. `granttap sign-in` opens the optional passkey or login
page.

A saved pairing is reused. Do not call `reconnect` unless they confirmed Add
another phone or Reconnect a phone on the connection card, or asked to move
this computer into their subscribed account.
`connect_with_passkey` is the old name of `sign_in`. `request_sign_in` is
different: it signs the person in to an outside service on the phone, not to
GrantTap.

## Settings (the person)

Codex Connected accounts lists external app accounts, not GrantTap phones.
The GrantTap connection card in the coding app shows this computer's account
(with **Show a QR** when a paired computer has none or GrantTap signed it out,
and an **Add a passkey or login** button next to "Signed in automatically · no
passkey or login yet." for an automatic account), the phones, and the one-time
QR under Add a phone, Add another phone, or Reconnect a phone. The iPhone app
scans it under Devices → Add a device (Scan QR).
granttap.com/connect handles coding-app approval and the optional passkey or
login; it does not generate a QR. Approving a coding app there with a passkey
also signs this computer in. All coding apps on this computer share the same
pairing room and the same sign-in.

For an interactive question, send the same complete prompt to the coding app
and GrantTap under one exact correlation. The first answer with that
correlation wins.
