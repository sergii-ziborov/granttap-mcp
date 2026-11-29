# Cursor Beta setup

The normal path is one command:

```bash
granttap setup
```

When Cursor is installed, setup installs GrantTap shell and MCP policy hooks
and removes any leftover user GrantTap entry from `~/.cursor/mcp.json`. Pair
and change settings in the GrantTap plugin and the GrantTap app. Do not add
GrantTap in Cursor Customize → MCPs.

Cursor Cloud Agents cannot reach `http://127.0.0.1`. An HTTP MCP entry
there — leftover user Customize → MCPs, or an old plugin `mcp.json` — is why
Cloud shows **Error · fetch failed**. The Marketplace plugin uses stdio
(`node -e` so cwd `$HOME` still starts GrantTap; on Windows the bootstrap
launches npm's JavaScript entry point through Node).
Authorize in the browser on `granttap.com/connect`; that page talks only to
the website, not to loopback. Pair on the connection card: scanning its QR in
GrantTap (**Devices → Add a device (Scan QR)**) pairs the phone and, on
GrantTap's relay with a GrantTap app that has QR sign-in, also signs this
computer in to your GrantTap account, with no passkey. With an older GrantTap
app the scan only pairs; `granttap sign-in` then signs this computer in. When
Cursor cannot show the card, run `granttap phone add` in your own terminal; it
waits for the scan and says whether this computer moved into the phone's
account.

If the Cursor integration later needs repair, run:

```bash
granttap cursor repair
```

That repairs the local helper and again removes a user GrantTap MCP entry.
It does not write GrantTap back into `mcp.json`.
