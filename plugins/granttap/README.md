# GrantTap for Codex, Claude Code, Cursor, and Grok Build

![GrantTap](assets/logo.png)

Approve, answer and steer your coding agents from iPhone, iPad and Apple Watch.
GrantTap for iPhone and iPad is a free download on the
[App Store](https://apps.apple.com/app/id6809739366); Apple Watch is a companion
to the iPhone app, and GrantTap for Mac is a free download on the Mac App Store.

<a href="https://apps.apple.com/app/id6809739366"><img src="https://toolbox.marketingtools.apple.com/api/v2/badges/download-on-the-app-store/black/en-us" alt="Download GrantTap on the App Store" height="40"></a>

GrantTap links local coding agents to an Account Mesh that can hold many
computers and Project Meshes. Each Task uses its selected computer route while
you approve requests, answer questions, inspect work, and steer tasks from
iPhone, iPad, Mac, or Apple Watch. An account can exist before any computer is
connected. The first QR scan creates or joins it; a passkey or login is
optional and can come later.

## Install from the GrantTap marketplace

### Codex

Install the durable local GrantTap helper on each Mac or Windows computer you connect:

```bash
npm install --global granttap-mcp
granttap setup
```

Install or update the plugin from the public GitHub marketplace:

```bash
codex plugin marketplace add sergii-ziborov/granttap-mcp
codex plugin add granttap@granttap
```

Codex **Connected accounts** does not list GrantTap phones. On the plugin page, click **Try now →
Connect GrantTap to this computer** to open its connection card in a conversation.
On a new computer the card's **Add a phone** shows a one-time QR; scan it in
the GrantTap iPhone app (**Devices → Add a device (Scan QR)**). On GrantTap's
relay the scan pairs the phone and, with a GrantTap app that has QR sign-in,
signs in with no passkey: this computer joins the phone's GrantTap account, the
phone joins this computer's, or both share the automatic account this computer
created. With an older GrantTap app the scan only pairs; `granttap sign-in`
then signs this computer in with your account's passkey or login. GrantTap's
relay serves an account that holds the app purchase; an automatic account has it
once a phone with the purchased app joins it, or once a scan with a phone signed
in to your account moves this computer there. With your own relay the scan only pairs. For another
iPhone or iPad, choose **Add another phone**; for the same phone after
reinstall, **Reconnect a phone**. If GrantTap later signs this computer out,
the card says so and offers **Show a QR**. An automatic account reads "Signed
in automatically · no passkey or login yet." with an **Add a passkey or login**
button: that optional step gives the automatic account its first passkey or
login on granttap.com, or moves this computer into an account you already have,
keeping the existing QR room; repeating it reuses the computer's machine
identity and updates its user-assigned display name. A saved computer pairing
does not automatically put a phone in Codex's account list. If a coding app
cannot operate the card, run `granttap phone add` in your own terminal, or
`granttap phone reconnect` for the same phone; it waits for the scan, says when
the phone scanned it, and says whether this computer moved into the phone's
account (what the phone did with the grant shows in GrantTap on the phone).
These commands refuse to print a private QR into redirected output or agent
logs. `granttap sign-in` opens the optional passkey or login page.

`codex mcp login granttap` authorizes Codex as an MCP client. Its browser page
at `granttap.com/connect` offers approval through a fresh GrantTap account
passkey on the Mac, or through the existing phone/QR flow. Passkey approval
authorizes this coding app to use this computer's local MCP and also signs this
computer in to that GrantTap account (its automatic account goes along when it holds nothing but this computer; otherwise this computer moves alone),
so a phone signed in to it links this computer without a QR.
The page also shows phone observations;
the connection card shows the pairing QR. The website does not receive pairing
keys or task content. Provider sign-in remains separate. Never paste a pairing
token or QR into chat. A Git marketplace plugin does not acquire the native
Connect modal of a registered remote OpenAI app merely by installing it.

After one iPhone is linked, its GrantTap Settings can show an expiring QR to
add another iPhone or iPad as a controller of the same Live computers. On
GrantTap's relay that QR also carries each computer's one-time account grant:
the new phone signs in to that computer's account, or, when that account is
automatic and the new phone is signed in to another account, the computer moves
there. Show it only to your own device. That device pairing is separate from
inviting a person into Project Mesh. Offline computers are listed as omitted and
need a fresh QR when they reconnect.

The `connection_status` tool opens GrantTap's connection panel in the
conversation. It shows connection
status, relay and phone observations, provider readiness, Connect, Refresh
status, and confirmed Reconnect controls.

### Claude Code

Install the same local helper first, then install the plugin:

```bash
npm install --global granttap-mcp
granttap setup
claude plugin marketplace add sergii-ziborov/granttap-mcp
claude plugin install granttap@granttap
```

The plugin starts GrantTap as a local stdio process, so `/mcp` needs no sign-in.
Claude Desktop refuses a non-https sign-in page, which a loopback HTTP MCP at
`http://127.0.0.1:17342/mcp` can only offer; remove such a leftover user entry
with `claude mcp remove granttap -s user`. Claude Desktop's PATH omits version
managers such as nvm, so `granttap setup` must have started the monitor, which
keeps a link to its Node in `~/.granttap/bin`. Then run
`/granttap:granttap-connect` or ask Claude for connection status.

### Cursor

After installing the helper, pair with the QR on the connection card (or
`granttap phone add`) and the GrantTap app; `granttap.com/connect` approves the
coding app. Do not add GrantTap in Cursor Customize → MCPs. Cloud **Error
· fetch failed** is leftover HTTP at `http://127.0.0.1:17342/mcp` — a user
MCP row or an old plugin `mcp.json`. The Cursor plugin is stdio (`node -e`).
Cloud Agents start that process. They cannot fetch `http://127.0.0.1`.

### Grok Build

```bash
npm install --global granttap-mcp
granttap setup
grok plugin marketplace add sergii-ziborov/granttap-mcp
grok plugin install granttap --trust
```

Open `/mcps` and authenticate GrantTap, then run `/granttap-connect` or ask
Grok for connection status.

The `connect` tool is QR first. An unpaired computer gets a one-time QR on the
card whose scan pairs the phone and signs in; a paired computer with no
account, or one GrantTap signed out, gets an automatic account and a reconnect
QR on the card; a paired, signed-in computer shows its status. It reuses a
healthy pairing and never rotates one merely to display a new QR.

## Included tools

- `connection_status` opens read-only connection controls and diagnostics.
- `set_runtime_auto_update` saves this computer's automatic runtime update setting.
- `sign_in` optionally gives this computer's automatic GrantTap account its first passkey or login, or signs it in to an account you already have (its automatic account goes along when it holds nothing but this computer; otherwise this computer moves alone).
- `connect` shows the one-time QR that pairs a phone and signs in, or reuses the current pairing.
- `reconnect` shows a new QR to restore the same phone or add another; it creates a fresh pairing only after explicit confirmation.
- `remove_phones` asks the person on a phone to remove paired phones that are no longer used.
- `computer_load` reads this computer's load and where its disk space went; it deletes nothing.
- `connect_with_passkey` is the deprecated name of `sign_in`, kept one more release.
- `notify` sends a task update to GrantTap.
- `ask_yes_no` asks for an explicit yes or no decision.
- `ask` asks for typed or spoken input.
- `request_sign_in` sends a browser sign-in for an outside service (not GrantTap) to the phone and waits for it.

Codex, Claude Code, Cursor, and Grok Build use the persistent local HTTP
service installed by `granttap setup`. Get the iPhone and iPad app on the
[App Store](https://apps.apple.com/app/id6809739366); see
[granttap.com](https://granttap.com) for the privacy policy and terms.

The connection card has an **Automatic updates: On / Off** switch. The saved
choice applies to this computer's GrantTap runtime and is read by the running
service without a restart. Off keeps the current version and stops future checks
and activation. Service configuration can lock updates off. This switch controls
the GrantTap runtime; marketplace plugin updates remain managed by the coding app.

The plugin and local MCP runtime are distributed under the [GrantTap Commercial Source License](LICENSE).
The GrantTap iPhone, iPad and Apple Watch app and hosted service have separate terms.
