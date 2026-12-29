# GrantTap MCP

[![npm](https://img.shields.io/npm/v/granttap-mcp)](https://www.npmjs.com/package/granttap-mcp)
[![CI](https://github.com/sergii-ziborov/granttap-mcp/actions/workflows/ci.yml/badge.svg)](https://github.com/sergii-ziborov/granttap-mcp/actions/workflows/ci.yml)
[![License: Commercial](https://img.shields.io/badge/license-Commercial-orange.svg)](LICENSE)

> **Remote control for your AI coding agents: from iPhone, iPad and Apple Watch.**

GrantTap puts the coding agents running on your computer in your pocket. Approve
a tool call, answer a question, read the latest reply and send the next message
from iPhone, iPad or Apple Watch, while the agents and your provider sign-ins
stay on the computer. Claude Code and Codex have the full control path;
Cursor (Beta) and Grok Build join where their local integrations support it.

`granttap-mcp` is the part that runs on the computer: the `granttap` CLI, the MCP
server and connection card, provider hooks and a background helper. Pair it with
the GrantTap app from the App Store for iPhone and iPad: one purchase, no subscription.

<a href="https://apps.apple.com/app/id6809739366"><img src="https://toolbox.marketingtools.apple.com/api/v2/badges/download-on-the-app-store/black/en-us" alt="Download GrantTap on the App Store" height="40"></a>

**iPhone and iPad:** on the App Store. **Apple Watch:** a companion to the
iPhone app, in the same purchase. **Mac:** on the Mac App Store.

[Website](https://granttap.com) ·
[App Store](https://apps.apple.com/app/id6809739366) ·
[npm](https://www.npmjs.com/package/granttap-mcp) ·
[Security model](SECURITY.md) ·
[Relay source](https://github.com/sergii-ziborov/granttap-relay)

## Quick start

On the computer where your agents run, with Node.js 22.13.0 or newer:

```bash
npm install -g granttap-mcp
granttap setup
```

1. `granttap setup` finds Claude Code, Codex, Cursor and Grok Build on this
   computer, installs or repairs their GrantTap hooks and starts the background
   helper. In an interactive terminal, a computer with no phone yet also gets a
   one-time pairing QR.
2. Open [GrantTap from the App Store](https://apps.apple.com/app/id6809739366)
   on your iPhone and scan the QR (**Devices → Add a device (Scan QR)**; the same
   QR comes from `granttap phone add` or the connection card). The scan pairs the
   phone. With the next GrantTap MCP release and a GrantTap app that has QR
   sign-in (a later iPhone and iPad update), the scan also signs in, with no
   passkey:
   - phone signed in, computer not: this computer joins the phone's GrantTap
     account;
   - computer signed in, phone not: the phone joins this computer's account;
   - neither signed in: both end up in the automatic account this computer
     created for itself.

   With an older GrantTap app the scan only pairs: then run `granttap sign-in`
   and use your account's passkey or login to sign this computer in.

   Otherwise a passkey or login is optional and can come later, in the app or
   with `granttap sign-in`. While this computer is alone in its automatic
   account it is added to that account, or, when it belongs to an account you
   already have, the automatic account is merged into that one. Once a phone or
   another computer shares the automatic account, add the passkey or login on
   the phone: entered on this computer it moves only this computer. GrantTap's
   relay serves an account that holds the app purchase. An automatic account has
   it once the phone with the purchased app joins it, or once you scan with a
   phone signed in to your account, which moves this computer there. With your own relay a QR alone is enough, and no account is
   involved. A phone already signed in to this computer's account also links it
   by itself, without a QR.
3. Add the plugin for your coding app (see [Install](#install)) to get the
   connection card and the tools in chat, and run `granttap status` at any time
   for a read-only readiness check.

`npx granttap-mcp` only starts the stdio MCP server that the plugins launch. Run
`granttap setup` from the global install: the background helper and the local MCP
service need a durable path, not npm's temporary `npx` cache.

## How the pieces fit

```text
 Your computer                         GrantTap Relay              Your devices
 Claude Code · Codex · Cursor ·  <=>   ciphertext only:     <=>    GrantTap for iPhone and iPad
 Grok Build + granttap-mcp             routes, queues, wakes        Apple Watch through iPhone
```

- **GrantTap app** — where you see the work and decide: Now, Tasks, chats,
  approvals, questions, Mesh and usage. iPhone, iPad and Mac on the App Store,
  Apple Watch through iPhone.
- **GrantTap MCP** (this package) — runs beside your agents. It reads their
  native sessions, enforces approvals in their hooks, delivers your messages and
  answers, and serves the MCP tools and connection card.
- **[GrantTap Relay](https://github.com/sergii-ziborov/granttap-relay)** —
  carries end-to-end encrypted traffic between the two and keeps it while a
  device is asleep or offline. It sees routing metadata and ciphertext, never the
  content. Its source is public.

## What's new

Available now, with GrantTap MCP 0.8.261:

- **`granttap relay` says what our server is for.** It takes up to two devices and two computers per
  account and can be slow. The command now names that limit and shows how to move to a relay you run
  yourself, where the limit does not apply.
- **What you pay for, in one place.** This page describes the single purchase of the app instead of
  the plans that are no longer sold.

- **A message no longer waits for background work.** A Claude chat that has answered and only waits for
  a test run or an agent takes the next message at once, and that work goes on. Before, the message
  waited up to ten minutes and the work was then stopped.
- **Kimi Code and Google Antigravity in agent pods.** An account of either can run in a Podman or Docker
  container with its own sign-in, as Claude Code already could.
- **Computer details appear sooner.** The version and the installed agents are sent first; sign-in and
  cache checks follow.
- **New tasks start on a busy computer.** A registered project folder is known by its path while Git is
  too slow to answer.

- **Answers of a busy chat arrive.** Claude Code writes pictures and copies of its requests between
  the replies, so a phone could get a page with no reply in it. A page now reads on until it holds
  them, and finished subagents are no longer read again on every refresh.

- **The computer's page names what runs.** Claude Code installed by its newest installer is counted
  as Claude again, not shown with no running process, as are Antigravity, Kimi Code and Cursor's CLI;
  the versions of Claude Code, Codex and Kimi Code are shown next to their Update.

- **Fewer questions to the relay.** A message waiting for a busy chat is asked about every five
  minutes and before it starts, not every two seconds.

- **Quiet when nobody is looking.** Close the app and this computer looks for your phone ten
  times every 30 seconds and ten times every five minutes, then sends nothing. Opening the app
  wakes it at once. Agents, queued messages, automations and limit continuations keep going, and
  approvals and questions are always sent.

- **Opening the app costs little.** The list of older chats, Project maps and tool counts go to the
  relay when they change, not on every refresh: the relay already keeps the last copy for your phone.

- **Less memory.** Usage of an old chat with a transcript of hundreds of megabytes is read in
  small pieces and once, and a list of many chats is written to disk once instead of once a chat.

- **The phone hears that a message arrived.** A message waiting for a busy chat no longer
  shows "Computer receipt not confirmed": the notice cannot be dropped for other traffic, and
  it is sent again when it was lost. This computer also stops resending Project maps that did
  not change.

- **Waiting messages no longer load the relay.** A message that waits for a busy chat was looked up on
  the relay every two seconds. Now it is looked up when it is about to start and otherwise every five minutes.

- **Your own relay.** `granttap relay set wss://your-relay` connects this computer through a
  relay you run yourself, and `granttap relay default` goes back. The relay's
  [self-hosting guide](https://github.com/sergii-ziborov/granttap-relay/tree/main/selfhost)
  has a ready image with automatic HTTPS.

- **Kimi Code CLI (Beta).** Install, sign in and update Kimi Code from Coding agents on the
  phone, then start a task with it or continue one GrantTap started. Kimi Code runs every
  action without asking in this mode, so a Task or Project with GrantTap rules refuses it.

- **Voice Inbox knows Antigravity and Kimi.** "Задача для Антигравити" or "Task for Kimi"
  sends the card to that agent.

- **The phone keeps Voice Inbox up to date without listing it all again.** After a change,
  or when you come back to the app, it asks this Mac only for the cards changed since the
  last one it has, the newest five.

- **A Voice Inbox card keeps what you said around the request.** "We have Crabrix, and its
  build fails" said just before the request goes into the card, so the agent knows what it
  is about and the Project named there is found; a next line that takes the request up
  again joins the same card.

- **Voice Inbox opens on "Task for Claude".** A recording may also start with
  "Задача для Клода" or "Task for Codex" (Claude, Codex, Cursor or Grok), and its cards go
  to that agent, even when the recorder misheard the name.

- **Voice Inbox finds Projects you name in Russian.** Say "в Крабриксе" and the card goes
  to the `crabrix` folder, even though the phone knows it by its Latin name. Cards read
  before the phone sent its Projects pick one up as soon as it does.

- **Voice Inbox from PLAUD.** Start a PLAUD recording with a start phrase and ask for
  tasks out loud. The Mac reads only the transcript of that recording, never the audio,
  and turns each request into a card on the phone with the agent, Project, computer and
  model it heard. Nothing reaches an agent until you tap Run. Connect PLAUD from the
  phone in Settings, Agents & Mesh; the sign-in stays in the Mac's Keychain.

- **Current Codex models.** The model picker and local Codex turns use the newer
  stable CLI already installed on the computer, including the desktop bundle.

- **Antigravity App and IDE in the task catalog.** GrantTap shows local conversations
  from the Antigravity App and IDE. Explicit, recent provider activity shows the
  conversation as working. Open discovered conversations in Antigravity to reply.

- **Claude Code in a pod.** From a computer's Add on the phone, an extra Claude
  Code account can run in a Podman or Docker container with its own
  subscription. It sees only the project folders chosen for it and its own;
  the computer installs Podman, starts its machine, creates the container and
  installs Claude Code itself (Mac and Linux).

- **Antigravity limits.** A chat with Google Antigravity shows the 5-hour and
  weekly limits that `agy usage` reports: Gemini models, and Claude and GPT
  models under their own name. The phone said no limits had arrived.

- **Antigravity ring on the Lock Screen card.** The card shows Antigravity's
  remaining limit after Claude, Codex, Grok and Cursor (iPhone build 385 or
  later; earlier builds keep their rings and ignore it).

- **Allow all actions for Antigravity.** A chat with Google Antigravity can
  let it approve every action itself (`--dangerously-skip-permissions`,
  still in its terminal sandbox). With Approve for me it can still refuse an
  action it wants reviewed, and nobody can review one on a headless turn
  (iPhone build 388 or later).

- **Antigravity in your repositories.** A task for Google Antigravity CLI in a
  repository that belongs to a Mesh Project starts. It was refused as needing
  Project rules, though the Project had none.

- **Lock Screen card.** A computer's update lists the Tasks working now first,
  counts them, and names each chat by the person's latest request, as the
  phone's list does. It also carries how much of each agent's account limit
  is left, which the card shows as a ring per agent.
- **Windows coding agents.** Sign-in, sign-in status, updates and chats sent
  from the phone start Claude Code, Codex and the other agents on Windows, and
  the MCP updates itself there. Computers on an earlier MCP need one manual
  `npm install -g granttap-mcp@latest`.
- **Claude desktop app on Windows.** The app's `claude.exe` shortcut in
  `WindowsApps` is no longer taken for Claude Code. A PC with only the app
  shows Claude Code as not installed, and the phone offers to install it.
- **Install a missing agent.** Coding agents on the phone can run the vendor's
  own installer for an agent the computer does not have yet.
- **Antigravity CLI sign-in and update.** Coding agents shows whether `agy` is
  signed in, signs it in through Google's page and the code Google shows, and
  updates it with `agy update`.
- **Chat whose folder is gone.** A message to a chat whose last folder was
  deleted, a temporary folder cleared by a restart say, continues in the
  closest folder that still exists instead of failing to start.
- **Loaded skills.** A skill or command text Claude Code adds to a chat is no
  longer shown on the phone as the person's own message or chat title.
- **Permission mode kept.** A Claude chat continued from the phone keeps the
  permission mode chosen on the computer, and the phone shows that mode.
- **Longer approval wait.** A hook waits 110 seconds for the phone's decision
  instead of 60.
- **Claude Code accounts.** A computer can carry a second Claude Code account
  and run each chat in its own account.

- **Computer status.** Linked computers report MCP status while cache size is
  measured in the background.
- **Agent restart.** GrantTap reports a restart as complete once the provider
  accepts the replacement turn.

- **Antigravity model and effort.** GrantTap 1.0.12 (356) can show the models
  that the Mac's Antigravity CLI lists, with the effort levels for each model.
  Approval options apply to the selected turn in Antigravity and Codex.

- **Automatic launch retry.** If the computer runs out of memory, disk space,
  or process slots before the agent starts, GrantTap explains the wait and
  retries the original launch automatically.
- **Google Antigravity CLI (Beta).** Start or continue a task with attached
  files on a paired computer with `agy` installed and signed in. The iPhone
  and iPad picker requires GrantTap 1.0.12 (build 353) or later.
- **Delayed responses.** After 30 minutes without a final answer, the
  computer reports the delay. On a compatible app, a turn that also has
  no recent activity offers a restart.

Previous releases include:

- **Video for the agent (app 1.0.10).** Choose Photos or Videos in the composer,
  or record up to 60 seconds with the camera. The phone shrinks the video and
  attaches up to six frames with their times, so Claude, Codex or Grok can see
  what is in it; a long video goes as its start, and its name says so.
- **Chat key for browsers (app 1.0.10).** Devices always offers it: scan the QR
  at granttap.com/account and granttap.com/control can read and answer your
  end-to-end encrypted chats. Read the warning first: with the key in your
  account, any browser signed in to it can read your chats.
- **The pairing QR signs in (app 1.0.9 or newer, MCP 0.8.216 or newer).** On
  GrantTap's relay a computer without a GrantTap account creates an automatic
  one, and the QR's sealed mailbox carries a one-time account grant: the
  computer joins the phone's account, or the phone joins the computer's. A
  passkey or login (`sign_in`, `granttap sign-in`) is optional and can come
  later; the Mac app uses the same grant to sign in in one step (0.8.225).
- **Runs linked to the chat that started them.** A `codex exec`, `claude -p` or
  `grok -p` run, a Claude subagent, or a run a script starts from a prompt file
  names the chat that started it and sits under it on the phone, with its end
  spelled out (`Codex stopped: …`, `Picture saved: …`). A chat the phone
  started is never guessed under another chat that only named its folder
  (0.8.228), and a chat that was goes to its repository's Mesh with the runs it
  started there (0.8.232).
- **Each repository in its own Mesh.** A chat that works in another repository
  with its own remote no longer brings it into its Mesh; only you add one
  repository to another's Mesh. Moving a chat to another Mesh offers a new Mesh
  for the repository the chat works in (0.8.232).
- **Tokens by tool.** The helper counts the tokens each MCP server, tool, skill
  and command was sent and gave back (0.8.222). The app shows them from 1.0.11.
- **Codex delivery that survives the Codex app.** When the desktop Codex app no
  longer serves its old connection, phone messages continue the chat through the
  Codex CLI instead of being refused (0.8.230). While the Codex app holds a chat
  open, its phone messages wait in the queue and go once the app lets go, instead
  of being refused; a resumed chat keeps its own model (0.8.233).
- **Automatic runtime updates.** The helper checks for a new version every hour
  and switches when running work allows, usually taking a chat's running turn
  along and never dropping a waiting message. Switch it off on the connection
  card.
- **End-to-end encrypted relay.** Messages, approvals and catalogs travel as
  ciphertext; a relay wake carries no task content.

GrantTap 1.0.11 for iPhone and iPad also includes Mesh → Skills for each project
on a computer and reordering or editing queued messages after they reach the
computer (requires GrantTap MCP 0.8.223 or later).

## Start here

- [What the runtime does](#what-the-runtime-does)
- [Connect your computer and devices](#account-mesh-and-devices)
- [What you pay for, and the limit of our server](#what-you-pay-for-and-the-limit-of-our-server)
- [Provider support](#supported-providers)
- [Install provider integrations](#install)
- [Messages, queues and decisions](#messages-queues-and-decisions)
- [Project Mesh and task transfer](#project-mesh-and-task-handoff)
- [Approvals and questions](#decisions-and-claude-questions)
- [Security and relay boundary](#relay-boundary)
- [Troubleshooting and help](#troubleshooting-and-help)
- [License](#license)

## What the runtime does

This repository supplies the local runtime: CLI, MCP server, provider hooks,
adapters, and wire contracts. It powers Project Mesh, Governance, and observed
usage while agents and provider credentials stay on your computer. Controller
traffic is end-to-end encrypted.

Known chats are read from their published native identities, without another
walk through every provider log. The local helper retains a private metadata
index so a restart can send current heads of the saved Now chats before a fresh
discovery scan. The Apple clients keep downloaded conversations, pictures, and
Mesh data locally for offline use; clearing that cache preserves the account login.
Large Claude parent and child transcripts are read in cooperative slices so network
heartbeats and decisions keep running. A live child retains its quiet parent
checkpoint, and an append during a scan is discovered on the next pass.

The chat's **Files** pill opens recorded changes for the current reply and the
Task's **All files** tree. Directory and text reads are paged, encrypted for the
requesting controller, and restricted to that native execution's admitted
checkout. Received previews remain on the device for offline inspection.
**Agents** opens nested execution conversations within the same Task.

Messages sent to a chat open in Codex Desktop continue that same conversation,
including while a turn is running. The runtime forwards them to the existing
desktop owner and preserves the delivery ID across retries. **Pause** reaches
that owner too. A provider acceptance receipt means Codex accepted the message; its answer
then arrives through the existing chat history. Relay storage is a separate stage.

The MCP runtime, plugins, and CLI use the GrantTap Commercial Source License.
Managed service use requires authorized GrantTap account access; official TestFlight
access remains free. Earlier releases through 0.8.75 retain their Apache-2.0
permissions. The Apple apps, Engine, relay, and website have their own terms.

## What you pay for, and the limit of our server

**GrantTap is one purchase on the [App Store](https://apps.apple.com/app/id6809739366)**:
$7.99 in the US, the local price elsewhere, for iPhone, iPad, Mac and the Apple
Watch companion. There is no subscription, no in-app purchase and no trial. This
computer runtime is on npm at no extra charge. Models, AI tokens and
coding-provider plans are purchased separately.

**GrantTap does not depend on our server.** Your agents run on your computers and
your chats are kept on your devices: when our server is slow or offline, the
agents keep working and what you have received stays readable. The server lets the
phone and the computer find and trust each other, and you choose which one does it:

| | GrantTap's server | [Your own server](https://github.com/sergii-ziborov/granttap-relay) |
| --- | --- | --- |
| Setup | none | Docker and a domain name |
| Devices with the app | up to 2 per account (a paired Apple Watch is not counted) | not limited by an account |
| Computers with agents | up to 2 per account | not limited by an account |
| Account | GrantTap account | none, a QR code pairs |
| Speed | a test server: it can be slow or briefly unavailable | your server's |
| Wakes a closed app | yes | no, messages arrive when you open GrantTap |

A computer running several supported agents counts once. To move to your own
server, start it on any machine with Docker:

```bash
git clone https://github.com/sergii-ziborov/granttap-relay.git
cd granttap-relay/selfhost
echo "RELAY_DOMAIN=relay.example.com" > .env
docker compose up -d
```

then add it to GrantTap MCP on every computer:

```bash
granttap relay set wss://relay.example.com
```

and enter the same address on every phone in **Computers → the computer →
Details → Relay**. Pairings, keys and history stay as they are, and
`granttap relay default` goes back to our server.

See [current pricing](https://granttap.com/pricing),
[terms](https://granttap.com/terms) and [Help / FAQ](https://granttap.com/support).

## Messages, queues and decisions

1. The controller encrypts the message or decision and submits it to the relay.
2. A **relay storage receipt** confirms that the relay saved it durably. The
   computer can be asleep or offline at this point.
3. The computer receives the packet when connected, routes it to the intended
   Task/execution and reports provider acceptance, failure or a required decision.
4. The provider's answer returns through the existing conversation.

A saved message does not mean the agent has started. Queue and delivery stages
remain distinct; bounded storage, retention, access checks and service limits
can reject a submission with an explicit error. A controller does not need to
wait for the execution computer before showing a confirmed relay save.

Use **Queue** to inspect waiting deliveries, **Send now** for an eligible queued
entry, and the available cancel action to stop a pending delivery. Dragging a
waiting message to a new place also reorders messages the computer already
holds, as long as none of them has started; the computer answers with the order
it will use. The text of such a message can be edited the same way; its
attachments stay as they were sent. Delivery IDs
survive retries so a transport retry is not a request to run the prompt twice.
An already accepted or completed provider operation cannot be undone by deleting
its local queue card. Provider-wide deny rules always take precedence over a
mobile approval, including workspace and native-tool restrictions.

## Account Mesh and devices

The Account Mesh is the person's relay space. It exists with zero computers and
can contain many computers and Project Meshes. The first QR scan creates or
joins it: with a GrantTap app that has QR sign-in, scanning a computer's pairing
QR signs the computer in to the phone's account, or the phone in to the
computer's, and when neither has one, both share the automatic account the
computer created, with no passkey and no password. A phone whose automatic
account already holds a computer or a purchase asks before that account is
merged into the computer's. An account can also be created or joined with a passkey from
**Devices** in the iPhone, iPad, or Mac app.

A passkey or login is optional and can come later, on either device: in the app,
or on this computer with `granttap sign-in`, `sign_in`, or **Add a passkey or
login** on the connection card (shown next to "Signed in automatically · no
passkey or login yet."). If it belongs to
an existing account and is entered on the phone, the phone's automatic account
is merged into it: its computers, phones and purchase move there, and each
computer keeps its machine identity. Entered on this computer, it merges the
automatic account only when it holds nothing but this computer; otherwise this
computer moves alone, and a first passkey or login can be added on this computer
only while it is alone in its account. If it does not, it is added to the current account. A merge only ever
folds an automatic account away; a scan never merges an account that has a
passkey or login. Entering the passkey or login of account X on a device that is
in another such account Y moves only that device to X; Y keeps its other
devices. When the phone and the computer are both in such accounts and they
differ, the scan pairs them and changes no account: the phone says this
computer is signed in to another GrantTap account.

A previously linked computer reuses its machine identity; signing in again does
not create a duplicate, and a computer removed from the account comes back as a
new one. The local helper reports the Mac's user-assigned Computer Name and
updates its account display name when that name changes. Device names are
display labels, not routing keys: each Task keeps the computer route selected by
its Mesh.

Install the local helper separately from the GrantTap app:

```bash
npm install -g granttap-mcp
granttap setup
```

The Mac app can join the Account Mesh before the helper is present and links it
when the installed helper becomes available. On GrantTap's relay the one-time
QR that pairs a phone is also the sign-in; with your own relay it pairs without
any GrantTap account.

**Signed in or not.** `connection_status`, the connection card, `granttap status`
and the Mac app's desktop status all report the same `accountLink.state`: `ok`,
`none` (no account yet: show this computer's QR and scan it with GrantTap),
`revoked` (GrantTap no longer accepts this computer's sign-in, for example after
it was removed from the account: show a new QR with `granttap phone reconnect`
or on the card and scan it; the computer gets a fresh automatic account and the
scan signs it in again), `seat_limit` or `no_subscription` (signed in, but the
account does not hold the app purchase or does not cover this computer; the codes
keep their earlier names. An automatic account moves into your account when its
QR is scanned with a phone signed in to it;
[Managed computers](https://granttap.com/account#managed-computers) shows which
computers are covered), or `unreachable`. They also say when the
account is automatic, with no passkey or login yet. The state comes from the
account service's own answers and is logged once per change in the helper log
(`[account] …`). A tool that cannot reach the phone because of it says so and
what fixes it, instead of "not paired": a new QR for `none` or `revoked`, the
account for `seat_limit` or `no_subscription`. On a paired computer on GrantTap's
relay the card shows **Show a QR** for `none`, `revoked` and an automatic
account without the purchase (**Sign in** instead while the QR on the card
carries no sign-in), a Managed computers link for the other coverage refusals,
and **Sign in again** while the account service is unreachable.
When a phone's scan or a merge moves this computer into another account, the
computer notices on its next account check, keeps its machine identity, and
logs the move once.
One GrantTap process at a time, whichever of the background helper, the MCP
service or a chat's MCP server holds the computer's lease, answers phones
signing in with the account, so a phone is answered whenever any of them runs.
See [account link state](apps/bridge/src/account-link-state/README.md).

## Phones paired with a computer

Every phone or iPad that scanned a QR for a computer keeps a key there until someone removes it, so test and
debug installs pile up. In the app, **Devices → a computer → Phones** lists each phone with its name or label,
**This iPhone**, and when it last reached the computer, and removes one (swipe or context menu), several, or
every phone not seen for 30 days. Removing the phone in use is its own confirmed action, **Unpair this
phone**, and the last phone always stays. On the computer, the GrantTap connection card in Claude, Codex, Grok
Build or Cursor (`connection_status`) lists the same phones with **Remove** on each and **Remove N** for those
not seen for 30 days; a removal there is confirmed on the card and then with a yes on a phone (`remove_phones`). A removed phone stops receiving from the computer at once, in every
running GrantTap process, without a restart; it comes back by signing in to the same account again, or with a new QR. Removing the first pairing hands
its place to the phone heard from most recently.

A computer accepts its first pairing plus 16 added phones. At the limit a new phone takes the place of the
added phone idle longest, provided that phone has not reached the computer, and was not added, for 24 hours;
the first pairing, a phone used in the last day and an open QR are never taken. When every place is in
use the new phone is refused with a pointer to the Phones screen; a phone signing in with the account is told
so instead of waiting, and the helper log says why.

The phone asks over the encrypted `device.manage` request it already uses for the computer's MCP and agent
controls, and the answer goes only to the phone that asked:

| Request | Fields | Answer |
| --- | --- | --- |
| `status` | — | `snapshot.phones`: `id` (sha256 of the phone key, 64 hex), `label` (its first 6 hex), `name` when the phone reported one, `thisPhone`, `primary`, `addedAt` and `lastSeenAt` in ms (absent when unknown). Absent from MCP 0.8.187 and older. |
| `phones-remove` | `computerId`, `phoneIds` (1–32) | Removes those other phones; refused when the list holds the phone asking. |
| `phones-remove-stale` | `computerId`, `notSeenForDays` (1–3650) | Removes every other phone not seen, and not added, for that many days. |
| `phones-unpair-self` | `computerId` | Removes the phone asking, answered before its key goes; refused for the only phone. |

A removal answers `device.manage.result` with `phase: "completed"`, `removedPhoneIds` and the updated
`snapshot` (none after `phones-unpair-self`); a refusal answers `phase: "failed"` with the reason in
`message`. An agent uses `remove_phones` instead, confirmed by the person on a phone. See
[paired phones](apps/bridge/src/paired-phones/README.md).

## A second Claude Code account on one computer

A computer can sign in to Claude Code more than once, for example with a work and a personal subscription,
without containers. In the app, under a computer's coding agents, **Add account** names one (Work, Home, or a
name of your own); the computer keeps it in its own Claude Code config folder, `~/.claude-<id>`, installs
GrantTap's hooks and MCP server there, and **Sign in** runs Claude Code's own sign-in for it from the phone.
New Task then offers each signed-in account after Claude Code ("Claude Code · Work"), and the chat runs in
that account from its first turn to its last: every message, resume, compaction and continuation. Chats
started in that folder on the computer itself (`CLAUDE_CONFIG_DIR=~/.claude-work claude`) show up too,
labelled with the account. The computer's own Claude Code sign-in is unchanged. Removing an account keeps its
folder, with its chats and sign-in, on the computer. Up to 8 accounts per computer; see
[agent accounts](apps/bridge/src/agent-accounts/README.md) and the
[`device.manage` contract](docs/device-management.md).

## Mac, iPhone, iPad, and Apple Watch

<p align="center">
  <img src="docs/images/iphone-command-center.png" width="230" alt="GrantTap Now with Needs You and at-risk tasks">
  <img src="docs/images/iphone-chat.png" width="230" alt="GrantTap live task timeline and composer">
  <img src="docs/images/iphone-mcp-usage.png" width="230" alt="GrantTap actionable usage overview">
</p>

<p align="center">
  <img src="docs/images/apple-watch-inbox.png" width="180" alt="GrantTap Needs You on Apple Watch">
  <img src="docs/images/apple-watch-approval.png" width="180" alt="GrantTap approval on Apple Watch">
</p>

<p align="center"><em>GrantTap iPhone and Apple Watch screens with deterministic sample work; no private user tasks are shown.</em></p>

## Supported providers

- Claude Code and Codex: primary local control and continuation paths.
- Cursor (Beta): Task visibility and supported local controls, with narrower coverage.
- Grok Build: local history and headless follow-ups through an installed,
  authenticated CLI; provider hook and scoped Mesh coverage remain narrower.

GrantTap reports the depth each provider actually exposes. Visibility does not
imply deterministic remote blocking or full mobile continuation.

The Mac app checks this runtime's local health endpoint without account login
or QR scanning. Signed Mac builds, including local test builds, ask for explicit
local access using the runtime's bounded PKCE consent flow and authenticated
loopback desktop bridge. The MCP forwards bounded requests to its same-user
runtime IPC. Mac Settings can configure encrypted address discovery or
install/start/stop the pinned personal relay. Runtime code remains outside the
Apple sandbox. The purchase terms and required
TLS/VPN reachability are documented in the Apple client repository.
The local HTTP MCP OAuth flow can be approved with a fresh GrantTap account
passkey on Mac. This authorizes the selected coding app to use this computer's
MCP endpoint and also signs this computer in to that account (an automatic
account is merged into it), so a phone signed in to the same account links it
without a QR. On GrantTap's relay the pairing QR signs the computer in as well;
on its own relay a QR pairs without a GrantTap account.
The iPhone and iPad app provides the mobile Project controller;
Apple Watch carries the compact attention and reply flow through iPhone.
The machine runtime and separately distributed Engine supply Project records,
policy coverage, Invocation history, and the distributed evidence graph.

Session catalogs report `lastMessageAt` only when a provider transcript has a
timestamped user or assistant message. `lastActivityAt` remains the separate
runtime activity timestamp and can include metadata or file updates. Clients
label that fallback as activity rather than presenting it as a message time.

## Project Mesh and task handoff

Project Mesh adds stable Project and Task identity above provider-native
sessions. A Task can retain its `taskId` across multiple executions, agents,
and computers while each native session remains intact.

Agents publish bounded progress, dependency, question, answer, claim, conflict,
and completion events through the existing `notify` tool, and read state from a
Mesh resource. Full transcripts and hidden reasoning are never mesh payloads.
Claims have TTLs; a colliding claim is rejected before it is recorded so agents
can choose different work or contact the owner before escalating to Needs You.
Observed edit-tool requests are intent claims, not confirmed writes. Resource
identity includes the repository; equal relative paths from separate repositories
do not conflict, and another checkout is a coordination warning. The path
matcher respects segment boundaries, so `src/auth.ts` and `src/auth.ts.bak`
are distinct. A live repository reading refreshes HEAD after commit or checkout.

When a separately distributed, verified GrantTap Engine is enabled on the
computer, the bridge sends content-free Invocation events before its small Usage
buffer is trimmed. Claude Code, Codex, and Cursor transcript scanners record
native call identity, request, reported outcome, resource path, and explicit
source gaps. The Engine owns the durable journal and bounded cursor history;
the phone requests the latest or older page under the Project E2EE key. A
reported successful tool call alone does not prove a filesystem change, and
unavailable Engine history is reported as unavailable.
The bridge does not yet produce verified filesystem-change events or attach
revision-bound impact/consumer links to individual Invocations. It leaves that
evidence unknown instead of treating an edit request or reported success as a
confirmed content change.
Claude Code and Codex denials with native call IDs are recorded as separate,
metadata-only hook events with the applied rule and policy revision; an
unidentified Cursor decision is not assigned to an invented call. Script and
`SKILL.md` fingerprints include a content hash when the local file is readable,
separate from their path identity. Missing content evidence remains unknown.

<p align="center">
  <img src="docs/images/iphone-projects-shared.png" width="200" alt="Projects: one owned by this phone, one shared by another">
  <img src="docs/images/iphone-linked-projects.png" width="200" alt="Two linked Projects with separate access scopes">
  <img src="docs/images/iphone-project-mesh.png" width="200" alt="A Project: Governance, members and computers, Mesh status, repositories, Tasks">
  <img src="docs/images/iphone-task-route.png" width="200" alt="A Task: executions, Runtime history, and resource claims">
  <img src="docs/images/iphone-handoff.png" width="200" alt="Task handoff: destination, push, and readiness checks">
</p>

<p align="center"><em>Shared Projects · linked repository bindings with separate Project access · Project management · Task execution history · handoff readiness</em></p>

<p align="center">
  <img src="docs/images/iphone-weavatrix-graph.png" width="200" alt="Full-screen architecture graph with sample evidence">
  <img src="docs/images/iphone-health-code-towers.png" width="200" alt="Full-screen Health code towers with sample evidence">
</p>

<p align="center"><em>These are deterministic simulator fixtures, not reports from a live customer repository.</em></p>

Health and Graph share one architecture build state. With Engine enabled,
active repository bindings schedule missing or changed analysis automatically;
manual rebuilds join pending work and return their own delivery receipts.
Usable reports persist privately on the computer across MCP restarts, while
the phone keeps its last received map visible during a rebuild. Source Git
revision and analysis content fingerprint are separate freshness facts.
Partial and unavailable reports retain their scope and status. Health separates
report freshness from completeness and offers local filtering, sorting and
diagnostics options. The code city has an independent legend, symbol-kind and
size colours, label and relation controls, and optional measured code checks.

Engine source checks carry measured function extent, a token-based cyclomatic
estimate, loop nesting and resolved call fan-in. The clients compare those
measurements with the selected thresholds. Green means within those checks; red
means review a threshold; unmeasured code remains unknown. Correctness, test
coverage and runtime performance are not inferred. Analysis uses this computer's
verified Git checkout roots, observed revision and local Git exclusions.

<p align="center">
  <img src="docs/images/iphone-chat-work-summary.png" width="200" alt="Files and Agents above the composer with deterministic sample work">
  <img src="docs/images/iphone-chat-files.png" width="200" alt="Saved Task checkout folder tree">
</p>

<p align="center"><em>Native build181 captures with deterministic sample data.</em></p>

An authenticated controller can request a separate, one-time device credential
for another iPhone or iPad from each Live linked computer. The phone packages
the resulting links in an encrypted, single-use QR. This adds the new phone to
the same device network and, on GrantTap's relay, also carries each computer's
one-time account grant: the new phone signs in to that computer's account, or,
when that account is automatic and the new phone is signed in to another
account, the computer moves there. It does not grant Project membership. Show it
only to your own device. Explicit human
decisions for a bound Project Task can be recorded through Engine Memory, and
a same-scope correction supersedes an earlier decision while retaining history.
The computer returns `recorded` only after the Engine confirms storage.

The capability catalog distinguishes local observations from installed and
initialized state. It does not yet transfer and apply complete MCP or skill
bundles to every host. Usage figures do not enforce spending caps. Project
Environment secrets injected into an agent process remain readable by that
process; a use-only credential broker is not part of this runtime yet.

For Claude Code, Codex, and Cursor, the provider hook runs inside the agent's
own session and sees the exact call. GrantTap attributes every `notify` to the
session that really made it and publishes the event only for that execution —
a model that learned another session's id cannot act in its name.
`granttap://mesh/current` therefore carries no Project data: an attributed call returns this execution's opaque
`granttap://mesh/<capability>` URI, and only that URI serves its Project, Task,
owners, claims, dependencies, and relevant events. Ownership transfer stays out
of the tool surface entirely: `HANDOFF_ACCEPTED` and `HANDOFF_REJECTED` are
decided by the runtime after receipt verification.

The first executable handoff path is Claude Code ↔ Codex across linked
computers. GrantTap builds a bounded Task Capsule from explicit task/git facts,
requires authorization from the phone or the owning Mac's local desktop channel,
creates a separate target branch/worktree,
starts the target execution, and returns a receipt bound to the exact capsule.
Cursor uses the same provider-neutral schema and trusted caller attribution.
Grok Build remains observable where available, but does not
yet expose a trusted caller hook, so agent-authored scoped Mesh events are not
offered for it. Unsupported remote-start paths fail closed instead of claiming
parity.

A capsule carries facts, not files. A handoff from a checkout with uncommitted
changes goes ahead with a warning — "This task has uncommitted changes. They stay
on this computer; the next agent starts from the last commit." — and the capsule
names the changes that stayed behind, so nothing is narrowed silently. Asked to
checkpoint from the phone, the source computer commits everything to `granttap/checkpoint/<task>`
from a temporary index, so HEAD, the current branch, and the working tree stay
exactly as the agent left them, and the capsule carries that commit. Nothing is
pushed unless the phone asks for it per handoff: then the source publishes the
branch the capsule names to the checkout's remote — never by force — before the
capsule leaves, a push that fails blocks the move, and a destination that lacks
the commit fetches that branch once before refusing. A handoff can also stay on
one computer: the same Task continues with another agent there, in a worktree
of its own from the same commit, taken up at once by the computer that
prepared it.
The person can select an advertised destination model and add a bounded comment.
Both travel inside the encrypted capsule; the destination includes the comment
in the new execution's opening message and starts the selected model. A model
change on the same computer and provider is a new execution of the same Task.

### Pause and resume

A chat can be held from the phone. The hold is enforced where the work
happens: every provider hook refuses every tool call from that chat — the
agent reads "GrantTap paused this chat from the phone" and is told to wait —
and a delivery already running for the chat is stopped. A message sent to a
held chat is refused for the same reason. Resuming lifts the hold; asked to
continue, the computer answers the phone at once and then delivers one
continuation prompt in the background, so "start" is one tap. The hold lives
in the runtime config as `pausedSessions` and is published on the session as
`paused`.

Claims do not wait for an agent to announce them. Every edit an agent makes is
visible in its transcript, so the runtime derives an intent claim from each
recent write — marked as seen rather than said, and expiring ten minutes after
the writing stops. Overlap is judged twice: the same file is a conflict, and
the same module is the warning that comes before it. A module is recognised
from the path alone, so every computer and the phone reach the same answer,
and the Task screen names who else is in this Task's files or modules while it
can still be avoided. The destination is refused just
as explicitly when the named commit is not on its computer, or when the
capsule's own resource claims overlap another execution's; GrantTap never
pushes or fetches on its own.

A Project usually binds more than one repository, and a bound repository can
say which of the others sit on the far side of its databases, topics, and APIs:
commit a [`WEAVATRIX.md`](https://github.com/Weavatrix/weavatrix-md) next to the
README and the runtime reads it — only the edges it states, nothing inferred —
and publishes them with the Project. The Task screen then names another Task
that is working on the other side of a contract this Task touches (the consumer
of a topic it produces, the caller of an API it changes), and the scoped
`granttap://mesh/{capability}` resource gives the agent the same `peers`,
`otherSide`, and `neighbours` so it can coordinate before it commits.

### Members, roles, and computers of their own

A Project is shared from the phone that owns it, and that phone stays the
hub: nothing a member does reaches a computer without passing through it.
The owner manages **company accounts** and repository grants separately from
Project Mesh membership. An account can cover selected repository IDs or all
company repositories; it does not join a Mesh merely because it has repository
access. A phone or tablet may pair to the account before any computer or
Project exists, with zero Project permissions. The owner then grants selected
Project IDs and a role to that device. Several devices may use the same account with different
Mesh grants. Before the phone forwards a complete Project snapshot, its key,
chats, or actions, the account must cover every repository ID in that Project.
Linked sub-Mesh Projects still require separate selection. These owner-phone
grants do not edit Git provider ACLs or give the MCP a company login.

*Invite a person* makes a one-time code, good for fifteen minutes; the other
phone scans it under *Projects → Join a Project*, and the Project arrives
there with the role the owner chose — Viewer, Member, or Admin — and the four
answers under it: see the Project's chats, write to them, post to the
Project, edit Governance. Each answer is checked on the owner's phone before
a message, a pause, a handoff, or a release is forwarded, and a refusal comes
back to the member's phone as a message of its own, naming the rule. Changing
a role takes effect at once; removing a member stops the forwarding at once,
though nothing already seen can be recalled.

<p align="center">
  <img src="docs/images/iphone-company-accounts.png" width="200" alt="Company accounts separate from Mesh device links">
  <img src="docs/images/iphone-company-repositories.png" width="200" alt="Selected repository IDs for one company account">
  <img src="docs/images/iphone-company-device-invite.png" width="200" alt="Controller device code before any Mesh Project grant">
  <img src="docs/images/iphone-members.png" width="200" alt="Members and computers of a Project, seen by its owner">
  <img src="docs/images/iphone-invite.png" width="200" alt="Invite a person: name, role, and the four answers under it">
  <img src="docs/images/iphone-join-project.png" width="200" alt="Join a Project from another phone: scan the invite or paste it">
  <img src="docs/images/iphone-members-shared.png" width="200" alt="A shared Project on the member's phone, with a computer of their own to add">
</p>

<p align="center"><em>Company accounts and repository grants · separate Mesh members and device links · joining from another phone</em></p>

A member works in the Project with computers of their own. Adding one hands
it the Project's mesh key over the pairing the member's phone already trusts,
and from then on that computer takes part in the mesh like any other: its
chats are the Project's, its claims are seen by every other computer, and a
Task can be handed to it.

A Project can pin new tasks to one confirmed computer. The endpoint id is
the stored computer identity, not the display name. Models offered on the
phone come from that host's catalog. Codex picker metadata is read from the
installed provider's account-scoped model cache, refreshed on each catalog
cycle. Visible models keep their descriptions, provider ordering and fetch
timestamp; hidden review/internal models are excluded. Expired data stays
unknown. Local Mac replies, like relay replies, pass the chosen model to the
existing native session. If the pinned host is offline, the
Project either refuses the create or queues it until a deadline — it does
not silently start the task elsewhere. A command issued for a previous
instance of the computer (a restore or clone that kept pairing keys) is
rejected. A pin is not a secure VM.

### A claim released by the person

A claim outlives an agent that crashed or was closed, and the files it names
stay fenced off until it expires. Touch and hold a claim on the Task screen
to release it yourself. The phone tells the computer that holds the claim,
and the computer answers with a result of its own: released, or refused with
the reason — no such claim on this computer, a claim that belongs to another
Project, a role that does not allow it, or no computer to ask. A refusal puts
the claim back on the phone with that reason beside it, so what the phone
shows is what the mesh holds. A release is written to the store as a
tombstone, so a snapshot or a late event from a computer that was away cannot
bring the claim back.

### Repositories of a Mesh

The repositories a Mesh holds are changed from the phone, one computer at a
time. The phone asks a computer which checkouts it knows: the ones it binds
to any Mesh and the ones its chats work in, each repository once, with where
it is bound. Adding a checkout binds its Git work tree to the Mesh on that
computer; a repository already in another Mesh on the same computer stays
where it is. Removing takes out one of that computer's own bindings, never
another computer's, and never the Mesh's last repository — delete the Mesh
instead. A removed repository stays out: chats that keep working in it, and
snapshots that still list it, do not bind it again until it is added back.
Only a controller paired with the computer is answered, and the answer goes
to that controller alone.

A Mesh made for a folder without Git never holds a repository that has its own
remote. A task begun in `~/dev` that works in `~/dev/app` keeps its history in
the folder's Mesh, while `app`'s chats, new ones at once, go to `app`'s own
Mesh. A folder Mesh whose folder has since become a clone of a repository with
a Mesh of its own is published with `project.supersededBy` naming that Mesh, so
the phone can leave it out of New Task and keep its tasks visible. See
[folder Meshes](apps/bridge/src/mesh/local-remote/README.md).

### Task reports

<p align="center">
  <img src="docs/images/iphone-report.png" width="200" alt="A Task report: figures first, then every table, as PDF or CSV">
</p>

A Task is reported from the phone as a PDF to read and forward, or a CSV with
every table: tokens, tool calls, wrong turns, CPU time, peak memory, and wall
time, by tool and by execution. Nothing leaves the phone until you choose
where it goes.

### Grok Bot as a scoped Mesh participant

Grok Bot is a persistent agent, not a coding-agent integration. The iPhone
issues a one-time encrypted Mesh Invite scoped to the Projects you select, and
the invite is redeemed on the trusted CLI:

```bash
granttap mesh connect <one-time-invite>
```

Grok Bot then runs `granttap internal mesh-mcp`, a separate scoped MCP server
that exposes only the twelve task-scoped Mesh operations. It cannot create
invites, change the relay, expand Project scope, or reach `setup`; revoking the
endpoint from the iPhone stops new Mesh operations immediately while local Task
history stays on the device.

## Decisions and Claude questions

Tap an approval card to inspect the exact tool parameters and configure Auto
allow for that chat. Apply waits for a receipt from the owning computer; an
unconfirmed command is never shown as applied. The grant remains tied to the
chat, Project, and current policy revision. Global DENY, paused automation, and
new governance revisions still take precedence.

Claude Code `AskUserQuestion` is delivered as a question form, including all
options and descriptions, multiple selections, and an Other answer. Complete
answers return through the same encrypted durable channel with Claude's original
question array. Questions always need a human answer; Auto allow cannot answer
them. A lost connection keeps Claude's local question flow available.

## Install

The local runtime and plugins are available under the [GrantTap Commercial Source License](LICENSE).
The iPhone and Apple Watch app and hosted service have separate terms.

Install the GrantTap plugin directly from this repository's marketplace:

```bash
# Codex
codex plugin marketplace add sergii-ziborov/granttap-mcp
codex plugin add granttap@granttap

# Claude Code
claude plugin marketplace add sergii-ziborov/granttap-mcp
claude plugin install granttap@granttap

# Grok Build
grok plugin marketplace add sergii-ziborov/granttap-mcp
grok plugin install granttap --trust
```

In Grok, open `/mcps` and authenticate the GrantTap server, then run
`/granttap-connect`. GrantTap's phone pairing and Grok's permission to use that
MCP server are separate. An existing pairing does not authorize a new MCP client.
If a Grok session does not start responding within one minute, GrantTap asks you
to inspect the original task before retrying. A turn that has started can keep
running; its later failure does not mean that the message was never delivered.

For Cursor, use the reviewed **GrantTap** Marketplace listing when it is visible
to your account. Reload Cursor. On this computer, run `granttap setup`. Pair
and change settings on [granttap.com/connect](https://granttap.com/connect)
and in the GrantTap app. Authenticate opens that page even when this Mac is
already paired — Approve the coding app, Reconnect, or Add another. A scan in
GrantTap authorizes a new device; a saved pairing does not skip the page.
Do not add GrantTap in Cursor Customize → MCPs. Cloud **Error · fetch
failed** is leftover HTTP at `http://127.0.0.1:17342/mcp` — a user MCP row
or an old plugin `mcp.json`. The Cursor plugin is stdio (`node -e`).

Open GrantTap from the plugin connection card. Pairing status, the one-time QR
whose scan pairs a phone and signs in (**Add a phone** before the first pairing;
**Show a QR** when this paired computer has no account or was signed out),
**Add a passkey or login** for an automatic account ("Signed in automatically ·
no passkey or login yet."), and confirmed reconnect stay on that card and in the
GrantTap app; `granttap.com/connect` approves coding apps and takes the optional
passkey or login. Do not ask an agent to print a pairing QR in chat. The same
tools still return readable MCP content in clients that do not render app UI.
Detailed plugin instructions are in
[`plugins/granttap/README.md`](plugins/granttap/README.md).

For the full background helper and provider hooks, install the CLI and run
setup:

```bash
npm install -g granttap-mcp
granttap setup
```

`granttap setup` detects supported local agents, installs or repairs their
hooks, installs the background helper, removes a leftover user GrantTap MCP
entry when Cursor is present, and, when no phone is paired yet, shows a one-time
pairing QR in an interactive terminal, whether or not this computer is signed
in: the scan pairs the phone and signs in. A computer that is paired but has no
GrantTap account gets an automatic one, and setup says to run
`granttap phone reconnect` and scan the new QR. It reports the account sign-in
and ends with one exact next action.

The background helper is what starts GrantTap with this computer: a
LaunchAgent on macOS, a per-user systemd unit (`granttap-monitor.service`) on
Linux, and a Task Scheduler task ("GrantTap Phone Monitor") on Windows that
starts at sign-in and is started again within a minute whenever it is not
running. Setup installs it after the QR has written the pairing, so it starts
with a pairing to run. When it cannot be installed, setup reports
`Background helper  Needs attention` and says why, and the connection card says
it under the QR; a run from npm's temporary `npx` cache is the usual reason on
Linux. The dedicated Windows helper takes the catalog lease from MCP servers
running inside individual chats. It publishes the computer's catalog and
measures agent process load from Windows process records.

Setup also prepares the separately distributed GrantTap Engine, which Graph,
Health and Project Governance need. It installs the release pinned for this
computer, verified by size and SHA-256, or uses the absolute executable given
with `--engine <path>`; that binary is checksummed here, because the checksum
is the only thing verified before it is launched. Pinned releases do not exist
for every computer: today only Apple silicon Macs (Engine 0.1.7) have one; Intel
Macs, Linux and Windows need an Engine supplied with `--engine` or in a standard
location. When no release exists for this one, or its download is
unavailable, setup keeps an Engine it declared earlier whose bytes still match
the saved checksum. Otherwise it searches the standard locations:
`engine/granttap-engine` in the GrantTap config directory,
`~/.local/bin/granttap-engine`, `/usr/local/bin/granttap-engine` and
`/opt/homebrew/bin/granttap-engine` (on Windows, `granttap-engine.exe` in the
config directory's `engine` folder and in the profile's
`AppData\Local\GrantTap\bin`).

Without any Engine, setup prints `Graph Engine unavailable on this computer:`
with the reason, reports `Project Governance  No engine found`, and still
installs the hooks, the background helper and, for an installed agent, the
local MCP service, checks Codex hook trust, offers pairing in an interactive
terminal, prints the summary and its next action, and exits 0. Graph and
Health then report the Engine as unavailable; chats, questions and approvals
keep working. An `--engine` value that is missing or is not an absolute path to
an executable file stops setup before it changes anything.

A paired monitor prepares the pinned managed Engine in the background and
retries a failed download. If an update cannot be downloaded, it keeps the
verified Engine already declared and retries when the helper next starts; a
computer with no pinned release is not retried. Initial catalog delivery does
not wait for background preparation.

The normal CLI surface is intentionally small:

```text
granttap setup [--engine <path>]
granttap setup --help
granttap status [--json]
granttap phone add|reconnect
granttap connect [--relay <wss-url>]
granttap relay [set <wss-url> | default]
granttap sign-in [--no-open]
granttap reset [--yes]
granttap mesh connect <one-time-invite>
granttap --version
```

`granttap --version` (also `-v` or `version`) prints the version of the
runtime the other commands run, including an automatically updated one, and
exits. `granttap setup --help` (or `-h`) prints setup usage without
running setup or writing any configuration.

`granttap phone add` shows a one-time QR for a phone, and
`granttap phone reconnect` one that restores the phone already paired. Both
need an interactive terminal and never print the QR into redirected output.
After the QR they wait for the scan (up to 15 minutes; Ctrl+C stops waiting),
print `Scanned.` when a phone opened the QR, and say only what this computer
can see: `Signed in to the phone's GrantTap account` when this computer moved
there, or that the phone is paired and, if GrantTap on the phone now shows
this computer's account, signed in to it (an older GrantTap, or a phone in
another account with a passkey or login, leaves both accounts as they were;
`granttap status` shows this computer's). `connect` reuses a valid
pairing; if none exists, it creates a one-time QR whose scan signs in the same
way. Custom relays are CLI-only and explicit; with your own relay the QR only
pairs.

`granttap relay` shows the relay this computer uses. `granttap relay set
wss://relay.example.com` moves it to [your own](https://github.com/sergii-ziborov/granttap-relay):
the address must answer as a GrantTap relay first, the pairing, keys and paired
phones stay, and nothing goes to GrantTap's relay or address directory any more.
Each phone then needs the same address, in Computers → this computer → Details →
Relay or by scanning `granttap phone reconnect`. `granttap relay default` goes
back to GrantTap's relay. An own relay has no Apple push key, so a closed app
receives its messages when it is opened. GrantTap's relay is a test server for up
to 2 devices and 2 computers per account and can be slow; your own has no account
limit ([comparison](#what-you-pay-for-and-the-limit-of-our-server)).

`granttap sign-in` is optional. It prints a one-time granttap.com page, opens it
in the browser (on macOS, Windows and Linux) unless `--no-open`, and waits. On
that page you add a first passkey or login to this computer's automatic GrantTap
account, or sign this computer in to an account you already have with its
passkey or login; with an older GrantTap app that cannot sign in by QR, this is
how the computer signs in. An automatic
account that holds nothing but this computer is merged into that account;
otherwise, or from an account that already has a passkey or login, only this
computer moves. `reset` moves active
pairing files to recoverable local backups before a new pairing can be created.

Cursor setup is automatic in the normal flow. The advanced repair command is:

```bash
granttap cursor repair
```

After Codex hooks are installed, open `/hooks`, review and trust both exact
GrantTap hooks, then restart Codex. GrantTap never treats installation as user
trust.

## MCP contract

`tools/list` returns exactly thirteen public tools:

| Tool | Contract |
| --- | --- |
| `set_runtime_auto_update` | When the user asks, turn automatic GrantTap runtime updates on this computer on or off; saves the preference without restarting services or changing pairing, tasks, or provider policy, and returns the connection state |
| `computer_load` | Read-only: this computer's memory, swap, CPU, free disk and heaviest apps, and the last summary of where its disk space went (agent folders, simulators and VM disks, package and build caches, project build output), each entry marked regenerable, history, protected or user data; `scan: true` measures again now. It deletes nothing |
| `connection_status` | Read-only: this computer's GrantTap account sign-in (`accountLink`: `state` none, ok, revoked, seat_limit, no_subscription or unreachable, `reason`, `checkedAt`, and `answeredBy`, the process answering phones; it also says when the account is automatic, with no passkey or login yet), saved pairing and every paired phone with its id and when it last reached this computer, QR expiry, relay observations, provider readiness, a newer runtime waiting to take over and why, and for the calling chat (Claude Code, Codex, Grok Build, Cursor) the phone messages queued behind its turn and its continuation after a subscription limit |
| `sign_in` | Optional: give this computer's automatic GrantTap account its first passkey or login, or sign this computer in to an existing account with its passkey or login (its automatic account goes along when it holds nothing but this computer; otherwise this computer moves alone); with a GrantTap app that cannot sign in by QR, or a QR that carries no sign-in, it is how this computer signs in; returns `passkeyUrl`, a one-use granttap.com page valid 15 minutes where the passkey or password is entered, and existing QR pairings stay unchanged |
| `connect_with_passkey` | Deprecated alias of `sign_in`, kept one more release |
| `connect` | QR first: unpaired, shows a one-time QR on the connection card (never in chat) whose scan in GrantTap pairs the phone and, with a GrantTap app that has QR sign-in, signs in with no passkey: this computer joins the phone's account, the phone joins this computer's, or both share the automatic account this computer created; paired but not signed in, or signed out, gives this computer an automatic account and shows a reconnect QR on the card; when the account service gives the QR no sign-in and this computer is not signed in, it also returns `passkeyUrl`, the `sign_in` page; paired and signed in, shows the existing pairing on the connection card |
| `reconnect` | After explicit confirmation, show a new one-time QR on the card to reconnect the same phone or add an independent controller device while retaining the current room; its scan signs in the same way as `connect`'s |
| `remove_phones` | Ask the person to remove paired phones that are no longer used, by `notSeenForDays` (never the phone heard from most recently; `connection_status` marks the 30-day ones `stale`) and/or `phoneIds` from `connection_status`; nothing is removed without a yes on a phone, and the phone that answers, any phone heard from while the question is open, and the last phone stay |
| `notify` | Send a non-blocking status of at most 2,000 characters that nobody answers, and/or one task-scoped Mesh event |
| `ask_yes_no` | Ask a yes/no question and wait about three minutes for the explicit answer; a timeout, or the person declining to answer, is neither yes nor no |
| `ask` | Ask an open question and wait about three minutes for typed or spoken text; the person may decline, and the agent hears so at once |
| `request_sign_in` | Sign in to an outside service, not GrantTap: send an https sign-in page to the phone, wait for the person, and deliver the browser's loopback redirect once to the port the CLI listens on; returns `completed`, `cancelled` or `timed_out`, never the page or the redirect's contents |
| `offload_task` | Request moving the calling Task to a compatible computer in its Mesh, keeping provider, model, effort and visible conversation; requires Automatic computer transfers, and `action=status` or `action=cancel` acts only on the caller's own request |

MCP `connect` accepts no custom routing, replacement, or key-rotation input.
`reconnect` is declared destructive and requires `confirmed: true`; the
existing pairing remains usable during a new enrollment attempt.
Setup is CLI-only because it changes provider configuration and must not be
available to a model through prompt injection.

A phone message delivered while more phone messages wait for the same chat carries one GrantTap
line after the person's words, saying how many follow and that repository-wide checks, full test
runs and publishing can wait for the last of them — whether it came through the durable queue or
directly, and in a moved Task's chat too. The phone's transcript view does not show it.

`notify` may alternatively carry one bounded task-scoped Mesh event. This does
not add another MCP tool or grant any global setup capability, and it publishes
only for the execution whose provider hook attributed the call.

`notify`, `ask_yes_no`, and `ask` accept an `operationId`. A named call is
remembered for fifteen minutes under the chat that made it, the tool, and the
arguments: a retry returns the answer already given instead of asking again,
a retry that arrives while the first call is still waiting waits for the same
answer, and the same name used for other arguments is refused. One chat's
name is never another's — the ledger is keyed by the execution the provider
hook attributed, and the hook carries the `operationId` with the call.

Provider-native approvals and mobile continuation require the matching local
adapter. MCP registration alone is never reported as proof that an integration
is ready.

### Signing in from the phone

When a CLI or service needs a browser sign-in (`wrangler login`, `gh auth
login`, `vercel login`, an OAuth consent page, a device-code page), the browser
would open on the computer, where nobody may be sitting. An agent calls
`request_sign_in` with the page's `url`, a `service` name, an optional `reason`,
and, when the CLI waits for a redirect to `http://localhost:<port>/…`, that
port as `callbackPort`. The request appears as a card in the calling chat on
the phone and opens in a browser inside GrantTap.

A redirect to `localhost` ends on the phone, where the browser is. While the
sign-in is open the app listens on that same loopback port, reads the request
line of the redirect, and sends its path and query back in `signin.result`.
The computer then repeats that one request against its own loopback address:

- only `GET`, only to `127.0.0.1` or `::1`, only to the port the request declared;
- once per request, and only while the request waits and has not expired;
- the path and query are bounded printable ASCII starting with `/`, so they
  cannot end a request line, add a header or name another host;
- a redirect in the CLI's answer is reported, never followed, and the answer's
  headers and body are dropped: the tool returns the status code alone;
- a result is taken only from a phone the request was sealed for, in the same
  pairing room and chat; a result for an unknown request is ignored.

Only `https` pages without a user name or password in the address are sent.
The address, the redirect's query and anything the person typed are never
logged and never returned to the agent. Phones and computers that do not know
`signin.request` or `signin.result` ignore them.

## What the runtime publishes

The bounded encrypted protocol preserves:

- provider, task, computer, model, workspace, branch, state, and summary;
- visible activity, delivery state, context and token counters;
- MCP, Skill, and CLI observations;
- child-agent relationships;
- per-capability outcome: `success`, `error`, `cancelled`, or `unknown`;
- what a call cost, where the machine can be observed while it ran.

An optional bounded `errorClass` may describe an error category. Full tool
error payloads are not copied into usage telemetry by default.

A shell call is named by the command it ran — `npm`, `git`, `xcodebuild` —
with the tool that ran it kept beside the name, so the usage screen can say
which tool was slow or failing rather than listing every call as Bash.

Machine load attributes to an agent everything the agent started — its
shells, its node workers, the build a shell ran — found through the process
tree, and names the heaviest kinds of process it runs (`node` ×19, `zsh` ×3)
so the phone can say what an agent is doing, not only that it is. The
executable path and the command line are read separately and joined by pid,
because a path with a space in it (`~/Library/Application Support/Claude/…`)
cannot be recovered from a command line split on whitespace.

The number can be opened. Each agent's sample carries its heaviest forty
processes one by one — pid, name, CPU, memory, and what the process was asked
to do with the executable's own path and any secret removed — and the same
load added up by chat. Claude Code hands every MCP server it starts the chat's
id in `CLAUDE_CODE_SESSION_ID`, and `ps -E` shows a process's environment to
its owner, so an agent's root process is named by its descendants; only that
one variable is read, the answer is remembered for the root's lifetime, and a
root that could not be named is asked about again after a minute. Each agent's
own folders (`~/.claude`, `~/.codex`, `~/.cursor`, `~/.grok`, plus Claude's
CLI cache) are measured with `du` in the background every ten minutes, top-level
child by child, and carried on the sample; a sample never waits for `du`. The
helper log says once in five minutes what each agent weighed, so a wrong
number on the phone can be traced to the computer.

A shell call is fingerprinted for Project policy by the command it runs —
`git`, `rm`, `npm` — so a Project can allow one command and ask about another
instead of deciding about the shell as a whole; a line with no command word
is still plain `Shell`.

### Chats started by another chat

A chat that runs another provider headless from its shell — `codex exec "…"`,
`claude -p "…"`, `grok -p "…"` — starts a chat in its own right. Its session
record names the chat that started it:

```ts
startedBy?: { agent: "claude" | "codex" | "grok" | "cursor"; sessionId: string }
```

The field is strict on the wire (no other key; the id is 8–128 characters of
`A–Z a–z 0–9 . _ -`) and is published even when the parent is on another
computer or gone; the phone decides how to draw the tree. Short picture runs in
a folder made for them stay nested conversations in their chat's
`childThreads`, as before.

The link is read from the run's live process — Claude Code and Codex hand every
command a chat runs that chat's id, and the run inherits it; only that variable
is read, only for headless provider processes this monitor did not start
itself — and written to `started-by.json`. A run whose process was never seen is
matched after the fact from the parent's transcript: a command that starts the
child's provider, carries the opening of its first request, and was running
when it started, on the same computer; a child two chats could have started
stays unlinked. Interactive sessions are never children. A child working in a
temp folder, a plain folder or one of its parent's checkout is in its parent's
Mesh and registers no Mesh of its own; one in a checkout of its own keeps that
checkout's. Details: [`apps/bridge/src/started-by`](apps/bridge/src/started-by/README.md).

### Uncommitted changes of a chat, and committing them from the phone

A chat whose working folder is a Git checkout carries `workingTree { branch?, detached?, ahead?,
behind?, changed, operation?, observedAt }`, read at most every five seconds per folder. The phone asks
`session.changes.query` for up to 200 changed paths with Git's status letters and a `treeToken`, and
sends `session.commit { message ≤ 2000, paths, treeToken, confirmWhileWorking? }`; the computer commits
exactly those paths (`git add -A -- …`, `git commit -m … -- …`, hooks run, no push) or refuses with
`changed`, `detached`, `operation`, `working`, `unavailable` or `failed`. Both answers go only to the
phone that asked. See [working tree](apps/bridge/src/working-tree/README.md).

### What a run's end says

A Codex turn that ends on Codex's own error instead of an answer says so: the chat's last message is
`Codex stopped: You’ve hit your usage limit.` (Codex's first sentence, without its links), its
transcript ends with that sentence, and the session carries `stopped { reason, message?, at }`
(`reason`: `usage_limit`, `rate_limit`, `context_window`, `sign_in`, `service`, `error`). A used-up
limit adds `usageLimit { resetsAt, autoContinue: false }`, read from Codex's "try again at …". An answer
Codex writes only in its newer `item_completed` or `task_complete` rows is shown like any other.

A headless run whose answer names a picture it saved inside its working folder shows `Picture saved:
<file name>` as its last message; the computer keeps a reduced copy and publishes it as the session's
`images` and on the answer that names it, readable with `session.image.query` by that chat and the chat
that started it. A Codex run nobody has asked anything yet is no chat and no Mesh Task until its request
appears, and Tasks an earlier runtime made for such chats (`codex task`, "Continue this coding task")
are left out of what the phone is sent. See [Codex outcomes](apps/bridge/src/sessions/scan/codex/README.md)
and [chat pictures](apps/bridge/src/helper-runs/README.md#pictures-a-chat-saved).

### Automations for any agent's chat

The phone's Automations sheet adds GrantTap's own automations to a chat: a name, a message, and a
schedule — once at a time, every N hours, daily at a time on chosen weekdays, or a five-field cron.
When one is due, the persistent monitor sends the message into the chat as a phone turn, only once
the chat is free (idle, nothing queued ahead of it) and not held by a usage limit; it waits for the
reset instead of running into it. After sleep it runs the latest missed run at most once, and skips
one more than 12 hours late. Pause, resume, edit, delete and Run now come from the phone, which shows
the next run, a run waiting and why, and the last run or skip. They work in Claude Code, Cursor, Grok
Build and Codex chats; Codex's own automations are listed beside them, unchanged. The monitor log has
one line per run or skip. See [GrantTap automations](apps/bridge/src/task-automations/README.md).

### One computer, whatever the network calls it

The Mesh keys a computer by an identity written down once, on first use, in
`computer.json` in the config directory — the hostname it had then — and
keeps it. A Mac renamed by the network it joins ("workstation.home" on one network,
"workstation.local" elsewhere) used to become a second computer with
its own open executions and repository bindings; now every later hostname is
remembered as a former name of the same machine, its leftover executions are
closed and its bindings marked unavailable, and the current hostname stays
what people see. `GRANTTAP_COMPUTER_ID` overrides the stored id.

### Run journal and prompt-time context

A message from the phone is answered by a fresh `claude -p --resume` of the
same chat. Its turns land in the transcript, but a session holding that chat
open never sees them — its context was built before they happened. The runtime
therefore journals every delivery: what was asked (without the attachment
note), what came back, which files were written, how many tool calls it took,
and whether the run was cut off by the ten-minute delivery limit. The Task
carries the same digest as `TASK_PROGRESS`, so the phone's timeline and the
Mesh show it. A `UserPromptSubmit` hook, installed beside the approval hook by
`granttap setup`, adds the unread journal to the next prompt of the live
session together with the Mesh brief — the other live Tasks in the Project,
who is in the same file or module, the other side of the repository, and any
question still unanswered — and names the MCP resource `granttap://mesh/map`,
one page of markdown with the whole Project: Tasks, who edits which module,
the other side of each repository, dependencies, and what just happened. That
resource is listed, because Claude Code reads only listed resources, and it is
scoped without a token: the host that starts an MCP server for one chat names
that chat, which nothing said over the connection can change — Claude Code in
`CLAUDE_CODE_SESSION_ID`, Grok Build in `GROK_SESSION_ID`, and a Codex CLI chat
by the one rollout its Codex process holds open (Codex gives its servers a bare
environment). Only the nearest host above the server counts, so a run a chat
started from its shell is not taken for that chat. `granttap://mesh/current`
serves the same chat's scoped state there. Cursor shares one server between a
window's chats; it and a Codex process with several chats open keep the
tokened `granttap://mesh/{capability}` and `…/map` forms from an attributed
`notify`, and `connection_status` names their chat from the provider hook's
record of that call. See [chat identity](apps/mcp/src/chat-identity/README.md). Background runs themselves
receive nothing from the hook; the journal is kept for the session a person
is in.

### Tool versions and updates from the phone

The status also names each provider's command-line tool as it answers on this
computer — its version, how it is kept current, and, for Claude Code, whether a
newer copy already sits on the disk (the Claude desktop app keeps its own; the
runtime uses the newest one it finds). A tool that lags the rest of the
environment fails in ways the phone can only report, so the phone can ask this
computer to update one: the phone names only the tool, and the command is the
runtime's, fixed by how the tool was installed — `claude update`, `agent
update`, `grok update`, the npm that owns the tool's prefix, or Homebrew. The
runtime never downloads a tool itself; a tool installed by an installer script
is left to a trusted terminal, with the command spelled out in the answer. The
result — version before and after, the updater's own output — comes back as
`tool.update.result`.

GrantTap derives usage from native provider transcripts and local OS samples;
it does not ask an agent to write a resource report. An MCP server can be
sampled directly while it runs. For a completed CLI call, a unique observed
process tree yields measured CPU time and peak RSS. If only agent-wide samples
cover a built-in tool call, GrantTap labels its divided share as attributed.
Ambiguous, unsampled, and historical calls remain unknown rather than borrowing
a number from another moment. Estimated context tokens are labeled separately
from provider-reported model tokens.

## Local enforcement

GrantTap can narrow later actions for an exact task only where a provider
offers a deterministic local hook. Global provider configuration always wins.
Read-only integrations stay read-only in the app instead of presenting a fake
toggle.

The user-facing approval modes map to the existing runtime policy:

| Personal UI | Runtime |
| --- | --- |
| Ask for approval | `ask` |
| Approve for me | `except_push` |
| Allow all actions | `full` |
| Use agent defaults | no GrantTap gate for that task |

Custom levels remain compatible. Native provider restrictions and global deny
still apply; a selected mode is distinct from a confirmed policy receipt.

## Project Governance

<p align="center">
  <img src="docs/images/iphone-governance.png" width="200" alt="Project Governance: one answer per kind of capability, and the enforcement it reached">
  <img src="docs/images/iphone-member-detail.png" width="200" alt="A member: role, answers, and removal">
</p>

<p align="center"><em>Governance for the whole Project · a member's answers, changed at once</em></p>

Capabilities are decided per Project, not per task. A policy names an effect —
`allow`, `ask`, or `deny` — for each kind (skills, MCP servers, shell and
scripts, file writes, deploy, network), and may name one capability alone: one
MCP server can be forbidden without forbidding every server. A named rule wins
over its kind, and a global deny always wins over a Project.

The phone authors the policy and hands it to every Project computer through the
relay, which holds the encrypted packet until each computer reads its mailbox;
a computer that was asleep receives it when it returns. Each computer applies
the policy through the GrantTap Engine, acknowledges the revision it enforces,
and reports coverage — enforced, observed only, unsupported, or unknown — per
capability kind, so the phone shows what is actually in force rather than what
was sent. Revision zero is a Project with no policy yet, and it is reported so
the first policy can be written.

A refused edit is answered, not swallowed. When a computer cannot apply a
policy — the phone built it on a revision the computer no longer holds, the
engine is not running, the policy is invalid — it sends
`project.policy.rejected` with the reason and the revision it actually holds,
then the policy it holds, so the phone can say what happened, keep the edit,
and offer it again on top of the current revision. The helper log carries the
same line. What the engine leaves null is sent as absent: the phone reads a
status strictly, and a `null` where a field was optional was read as a wrong
value and the whole status dropped.

A shell call is fingerprinted by the command it runs (`git`, `rm`), a deploy or
network call by the phrase that made it one (`git push`, `curl`), so a named
rule can forbid pushing or deleting while the rest of the shell stays allowed.
A commit or pull request whose command carries a co-author or "generated with"
trailer is fingerprinted as `co-authorship`, its own row in the phone's Shell
table, so a Project whose history is authored by people can deny the trailer
and leave git alone.

Evaluation happens in the provider hook before the action runs, with a deadline
long enough for a busy machine to answer. A missed answer falls back to the
legacy GrantTap gate rather than to a silent allow, and content never crosses
to the engine: it receives a capability fingerprint, not the command or file.

A refusal is said where the action was. Each one is written down for its chat,
and the timeline carries it as a status row naming the rule and the reason,
beside the call it stopped. On the phone a rule is written where the need for
it appears: touch and hold a tool on the Project page, or use the Governance
menu on a tool's call history, to allow, ask, or deny it for the Project.

## Relay boundary

Pairing and task keys are generated locally. The relay receives opaque routing
metadata and ciphertext, not provider credentials or task plaintext. Pairing
handoff uses a relay-visible random mailbox ID plus an independent transfer key
that stays in the QR. On GrantTap's relay the sealed mailbox also carries a
one-time account grant (15 minutes, single use), never the visible QR link; the
phone redeems it with granttap.com over HTTPS. No account hand-off goes through
the relay room, and the relay never sees the grant.

An APNs wake is content-neutral. It contains no prompt, task title, command,
path, request ID, or ciphertext. A task Live Activity update carries its
preview to APNs only as ciphertext, which the phone decrypts. See [SECURITY.md](SECURITY.md) for the
complete boundary and reporting instructions.

## Troubleshooting and help

- **Computer not visible:** run `granttap status`, check the helper is running
  and the **GrantTap account** line says Signed in (otherwise run
  `granttap phone reconnect`, or `granttap phone add` with no phone yet, and scan
  the QR with GrantTap; with a GrantTap app that has no QR sign-in yet, run
  `granttap sign-in`), then check Devices in the controller. The phone and the
  computer must be in the same GrantTap account; a display name or IP address is
  not a computer identity.
- **Not covered right after the scan:** an automatic account does not hold the
  app purchase yet. Scan this computer's QR with the phone that has GrantTap
  signed in to your account to move it there, or run `granttap sign-in` and use
  that account's passkey or login.
- **"This computer is signed in to another GrantTap account":** the phone and
  the computer are in different accounts that both have a passkey or login, so
  the scan paired them and changed neither. Run `granttap sign-in` and use the
  phone account's passkey or login to move this computer there, or sign the
  phone in to the computer's account.
- **Mac asks for local access:** complete GrantTap's local consent flow for the
  installed helper. A provider OAuth login and granting the Mac app local access
  serve different purposes.
- **Message saved while the computer is offline:** keep the queued entry. A
  relay receipt confirms storage, while the agent can continue only when its
  execution computer and provider become available.
- **An approval cannot be completed:** open the exact Task and inspect its native
  restriction or pending form. GrantTap cannot override a provider's global deny.
- **History or Agents missing:** check that the execution is routed to the right
  computer and update both the helper and controller. Nested agents stay inside
  their parent Task; they are not separate root Tasks.
- **Health has no current architecture:** check the reported checkout and Engine
  on the publishing computer, then request a rebuild. An old or partial report
  remains inspectable and must not be treated as verified current architecture.
- **No purchase shown:** plans are sold in the iPhone and iPad app; Mac Local
  is bought in the Mac app from the Mac App Store. A storefront where
  GrantTap is not offered shows no purchase, and TestFlight does not require
  one. Use Restore Purchases for an existing
  Apple purchase and the same GrantTap account (its passkey or login, once
  added) for account access.

Update the helper with `npm install -g granttap-mcp@latest`, then reopen the
coding-provider integration if it still runs an older process. Keep existing
pairings; resetting an account or removing local history is not an update step.

[Help and connection pictures](https://granttap.com/support) are also available
in the Apple apps. Use the support contact there for product issues. Report
security vulnerabilities through [SECURITY.md](SECURITY.md); do not put pairing
QR codes, credentials or private chat transcripts into public issues.

## Node.js requirement

Install the latest patched Node.js LTS release. GrantTap requires Node.js
22.13.0 or newer; Node.js 18 and 20 are not supported. The CLI checks this
before loading dependencies or changing local configuration. The npm `engines`
field also reports this requirement, but npm may only warn unless engine checks
are enforced by the installer.

## Development

```bash
npm install
npm run typecheck
npm test
npm run package:allowlist
npm run test:coverage   # macOS only — see below
```

Set `GRANTTAP_TEST_CONCURRENCY=1` when running checks alongside heavy builds;
the default is four test workers, and the same assertions and coverage gates apply.

`npm test` runs everywhere. Both suites run with an isolated `HOME`, so a
developer's own Claude/Codex/Cursor data can never inflate a local result: the
numbers on this machine and in CI are the same. The coverage contract is
measured on macOS because the background helper, the Cursor OAuth service, and
the installer only execute there, so a Linux percentage understates real
runtime coverage. CI runs the cross-platform suite on Linux and the coverage
gate on macOS, and `npm publish` enforces the same gate through
`prepublishOnly`.

Do not publish from a dirty checkout or before the package allowlist, tests,
typecheck, and release checks pass.

## License

GrantTap MCP, its CLI, and bundled plugins are distributed under the
[GrantTap Commercial Source License](LICENSE). The Mac, iPhone, iPad, and Apple Watch apps are licensed separately.
Third-party dependencies retain their own terms; see
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

GrantTap is not affiliated with Anthropic, OpenAI, Apple, Anysphere, or xAI.

## Repository facts and execution checkout

Version 0.8.29 adds optional encrypted repository Git observations: canonical
identity, branch/HEAD, dirty state, recent commits, contributors and branch
totals. Both phone publication and the native Mac reader use the same bounded
read-only Git source. Missing data is explicit. Claude and Codex can detect
sustained structured work in a different checkout without interpreting chat
titles. Task identity and its original coordination/access scope survive.

See [repository observations](apps/bridge/src/mesh/repository-details/README.md).

The relay can retain recipient-encrypted catalogs, Mesh snapshots, capability usage and recent chat heads for reconnect without the computer. This bounded seven-day read cache is separate from the durable encrypted command queue. See [relay state publication](packages/core/retained-state/README.md). The relay never receives decryption keys or readable chat content.

Tools & Skills matches recorded usage to the exact computer, provider and execution. Codex's native history projection supplies actual MCP invocation IDs, results and durations, including calls made through Code Mode. Claude Code uses observed tool-use, result and Skill records, aggregating MCP and skill calls before its recent-detail cache is trimmed. Execution summaries remain available when older call details fall outside the recent-event budget. Counts describe recorded evidence; installation and permission do not prove usage. Missing resource measurements remain unknown. See [native capability history](apps/bridge/src/sessions/native-capability-history/README.md).

## Hang recovery

If the background monitor stops responding for two minutes, it records the fault and
restarts as a clean process, at most three times an hour. Past that it stays up and
only reports, so a recurring hang cannot become a restart loop. Sleep does not count.
See the [runtime watchdog](apps/bridge/src/runtime-watchdog/README.md).

## Automatic runtime updates

Installed GrantTap background services check for stable MCP updates automatically, once an
hour with one small registry request; a failed check is retried after 5, 10, 20 and 40 minutes,
then hourly.
Verified updates are staged separately and applied after active requests and pending
decisions finish. Startup failures restore the previous version. Pairing and task
policies are retained; source checkouts and running provider processes stay in place.

A computer that always has a chat running is never idle on its own. A chat's turn started
from the phone therefore keeps running through the switch: its output goes to a private
file instead of a pipe, the new version takes the run over by its process, and sends its
answer when it ends. When an update is ready, the background monitor stops starting newly
arrived phone messages while the work it cannot hand over ends — usually seconds, ten
minutes at most — and then switches. Messages that arrive meanwhile are kept and
delivered by the new version; none is refused or run twice. If such work outlasts the ten
minutes, messages run again and the update follows when it has ended. `connection_status`
and the phone's computer status say what a waiting update waits for, since when, and when
it is tried again. See [runtime updates](apps/bridge/src/runtime-updates/README.md) and
[runs that outlive their monitor](apps/bridge/src/reply/survival/README.md).

In the plugin's GrantTap connection card, use **Automatic updates: On / Off**.
The choice is saved for this computer and takes effect without restarting the
service. Off prevents further update checks and activation; an already running
download may finish staging, and the current runtime keeps running. Turn it on to
resume automatic checks. `GRANTTAP_DISABLE_AUTO_UPDATE=1` on the service overrides
the card and keeps the switch disabled.
