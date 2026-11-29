---
description: The agent connects this computer to GrantTap
---

Call GrantTap tools yourself. Do not ask the person to pair in this chat.

1. Call `connection_status`.
2. If this computer is not paired, or on GrantTap's relay it is not signed in to
   a GrantTap account, call `connect`.
3. Do not print a pairing URI, token, or QR in chat.
4. The GrantTap connection card shows the device list and one-time QR when
   Cursor supports interactive MCP Apps. Scanning it with GrantTap (Devices →
   Add a device (Scan QR)) pairs the phone and, on GrantTap's relay with a
   GrantTap app that has QR sign-in, signs in too; no passkey is needed. With an
   older GrantTap app, call `sign_in` for the computer's sign-in page.
   `granttap.com/connect` approves the coding app but does not display a pairing
   QR. If the card cannot call tools, tell the person to run `granttap phone add`
   in their own terminal.
