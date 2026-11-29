---
name: granttap-connect
description: The agent connects this computer to GrantTap. Use when work needs pairing or the user asks to connect, pair, sign in, or repair.
---

# GrantTap connect

The person does not pair in chat. You connect this computer by calling tools.

## Chat (you)

1. Call `connection_status`.
2. If this computer is not paired, or on GrantTap's relay `accountLink.state`
   is `none` or `revoked`, call `connect`. It puts a one-time QR on the connection card. On
   GrantTap's relay, scanning it with a GrantTap app that has QR sign-in pairs
   the phone and signs in, with no passkey: this computer joins the phone's
   GrantTap account, or the phone joins this computer's. With an older GrantTap
   app the scan only pairs; then call `sign_in`. When the QR carries no sign-in,
   `connect` also returns a `passkeyUrl` sign-in page: give it to the person.
3. Never print a pairing URI, manual token, or QR in chat.
4. Never put a private pairing QR in this conversation. If the host cannot
   call tools from the connection card, explain the local interactive-terminal
   path: `granttap phone add` or `granttap phone reconnect`. It waits for the
   scan and says whether this computer moved into the phone's account.
5. A passkey or login is optional. Call `sign_in` only when the person asks to
   add one or to move this computer into an account they already have.

A saved pairing is reused. Do not call `reconnect` unless they confirmed
Add another phone or Reconnect a phone on the connection card.

## Settings (the person)

The GrantTap connection card in this host shows the device list and one-time
QR under Add a phone, Add another phone, or Reconnect a phone when the host
supports interactive MCP Apps. GrantTap on iPhone scans it under
Devices → Add a device (Scan QR). granttap.com/connect handles coding-app approval, phone
observations and the optional passkey or login, but does not display a pairing
QR. All coding apps on this computer share one room.

For an interactive question, send the same complete prompt to Cursor and
GrantTap under one exact correlation. The first answer with that correlation
wins.
