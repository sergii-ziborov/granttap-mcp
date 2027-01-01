# GrantTap Cursor plugin

Approve, answer and steer your Cursor agents from iPhone, iPad and Apple Watch.
GrantTap for iPhone and iPad is a free download on the
[App Store](https://apps.apple.com/app/id6809739366); Apple Watch is a companion
to the iPhone app. Cursor support is Beta: GrantTap shows Cursor chats and the
local controls Cursor's integration supports.

<a href="https://apps.apple.com/app/id6809739366"><img src="https://toolbox.marketingtools.apple.com/api/v2/badges/download-on-the-app-store/black/en-us" alt="Download GrantTap on the App Store" height="40"></a>

GrantTap connects Cursor to the GrantTap phone app. The Marketplace plugin
ships stdio MCP. Pair and change settings in the plugin connection card and
the GrantTap app. Do not add GrantTap in Cursor Customize → MCPs. GrantTap
keeps each phone response tied to the exact originating chat and prompt.

## Connect Cursor

Install the supported CLI on this computer, then run:

```bash
npm install -g granttap-mcp@0.8.264
granttap setup
granttap status
```

The commands have separate jobs:

1. `granttap setup` detects Cursor, installs policy hooks, and removes any
   leftover user GrantTap entry from `~/.cursor/mcp.json`.
2. `granttap setup` also installs the background task-sync helper.
3. `granttap status` performs a read-only readiness check.

After `granttap setup`, open the GrantTap connection card in Cursor for **Add a
phone**, **Add another phone**, or **Reconnect a phone**. Scan its QR in the
phone app (**Devices → Add a device (Scan QR)**). On GrantTap's relay, with a
GrantTap app that has QR sign-in, the scan also signs in, with no passkey: this
computer joins the phone's GrantTap account, the phone joins this computer's,
or both share the automatic account this computer created. With an older
GrantTap app the scan only pairs; `granttap sign-in` then signs this computer
in. GrantTap's relay serves an account that holds the app purchase.
If Cursor does not render or operate the card, run `granttap phone add`
in your own interactive terminal; it never prints the QR to an agent log, waits
for the scan, and says whether this computer moved into the phone's account.
`granttap.com/connect` approves the coding app, shows phone observations, and
takes an optional passkey or login (`granttap sign-in`).
Cloud **Error · fetch
failed** is a leftover HTTP MCP at `http://127.0.0.1:17342/mcp` — either a
user Customize → MCPs row or an old plugin `mcp.json`. The current plugin is
stdio (`node -e`) so Cloud never fetches loopback.

On Windows, `granttap setup` registers the local helper and phone monitor as
least-privileged jobs under your signed-in account. Install Node.js 22.13.0 or
newer and the current `granttap-mcp` package on that same Windows computer. The jobs restart
after a crash and keep running when Cursor closes.

The plugin `mcp.json` starts GrantTap with `node -e` so Cursor's cwd=`$HOME`
does not have to contain `stdio-bootstrap.js`. On Windows it runs npm's
JavaScript entry point through Node, avoiding command-shell quoting. Do not add a GrantTap URL to
`~/.cursor/mcp.json`.

## Install the Cursor plugin

The plugin source is public under the GrantTap Commercial Source License at
`sergii-ziborov/granttap-mcp`. Cursor Marketplace listings require Cursor's
review; a Git import does not automatically receive marketplace updates. Install
the reviewed **GrantTap** listing when it is available to your account, or
import the public repository once and reload Cursor. The plugin adds `/connect`, a connect
skill, and the exact-correlation rule; `granttap setup` configures the local
MCP endpoint separately.

Pushing this repository updates the plugin source. Cursor reviews marketplace
updates separately, so confirm the displayed version after review. Keep `name`
as `granttap` and the GitHub URL as `sergii-ziborov/granttap-mcp`; do not create
a second listing. The only Cursor marketplace file is the repo-root
`.cursor-plugin/marketplace.json`, and it lists this plugin once.

If Customize or Marketplace shows both a lowercase **granttap** cube and an
orange **GrantTap** card, uninstall or unpublish the cube. Keep the single
**GrantTap** entry with the orange check-and-wave icon. On the same computer,
rerun `granttap setup` and `granttap status` so the MCP service and hooks point
to the permanent npm install instead of an old temporary path. A workspace-scoped
import is not needed when the user-scoped plugin is already installed.

## Exact dual-channel behavior

For an interactive question or approval, Cursor and the phone receive the same
complete prompt under one correlation identity. The first answer carrying that
exact correlation wins. A response from another chat, agent task, or older
prompt must never resolve the current request.

## Included files

| Path | Purpose |
| --- | --- |
| `.cursor-plugin/plugin.json` | Cursor plugin manifest |
| `mcp.json` | Plugin stdio MCP (`node -e`, cwd-independent). Do not add GrantTap to user `mcp.json`. |
| `stdio-bootstrap.cjs` | Readable bootstrap used by tests and the inline MCP command. |
| `assets/logo.svg` | Plugin logo |
| `rules/dual-channel.mdc` | Exact prompt/correlation rule |
| `skills/connect/SKILL.md` | Authorization, pairing and QR sign-in workflow |
| `commands/connect.md` | `/connect` command |

Troubleshooting details live in
[`docs/cursor-authorize.md`](../docs/cursor-authorize.md).

## License

The plugin is distributed under the [GrantTap Commercial Source License](LICENSE). The GrantTap iPhone,
iPad and Apple Watch app and hosted service have separate terms.
