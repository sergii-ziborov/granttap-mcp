# Changes in GrantTap MCP

The newest changes come first. Versions of the app itself are in the
[version history](https://granttap.com/support#version-history).

## 0.8.268

- **A chat's queue lives on your computer.** Messages waiting for a busy chat used to stay on the phone and went
  out one by one only while the app saw the chat. The phone now leaves them with the computer at once: they are
  saved on its disk, start in order as the chat becomes free, with the app closed or the phone away, and survive a
  restart. Deliver now, cancel, hold, move and edit keep working from the phone, which shows what the computer
  answered. Without a connection messages wait on the phone until it returns. The GrantTap app does this from
  build 434.
- A message the agent refuses says why on the phone and no longer stops the ones behind it.

## 0.8.267

- **Background work has names.** A chat that waited on a background task said only how many there were. The
  computer now sends what runs: the command, agent, monitor or workflow by the agent's own description, and since
  when. Secrets in a command are removed. The GrantTap app lists it from build 431.
- Monitors and workflows a chat left running count as background work too, and a command without its own limit
  counts for half an hour, as Claude Code runs it, instead of ten minutes.

## 0.8.266

- **Your computer is reachable away from home.** The phone and the computer connect to each other at the
  same moment, straight through both routers. There is nothing to set up: no VPN, no opened port, no other
  service. GrantTap's server only passes on the phone's sealed address; messages never go through it. The
  GrantTap app needs its next version for this.
- Some company networks and mobile carriers refuse such connections. There, open the port `granttap relay`
  names on your router or run your own relay, as before.
- **Less work for the computer.** A commit no longer starts a full repository analysis: background analysis rests
  thirty times as long as it took. Cursor's database is read again only after it changed, and the relay on this
  computer no longer reads every stored chat on each update.
- **Fewer tokens.** The description of `notify` is almost half as long, an answer about a Project says everything once,
  and Cortex Loom shortens it only where long texts repeat (by about a third in our measurement).
- **Your own relay can refuse strangers.** Its version 0.3.0 keeps the computers it knows and takes no others
  with `RELAY_NEW_ROOMS=0`, and brings fixes of the WebSocket library. Update it with
  `git pull && docker compose pull && docker compose up -d`.
- Addresses of VPN interfaces are no longer offered to phones, and the instructions ask for no other service.

## 0.8.265

- **Messages go directly between your phone and your computer.** GrantTap's server keeps sign-in and the
  computer's sealed address, and no longer carries chats, tasks, Mesh updates or notifications. A computer
  paired through GrantTap starts serving its phones itself after the update, also on Windows.
- **Away from home needs a way in.** On the same network nothing is needed. Elsewhere
  open the port `granttap relay` names on your router, or run your own relay. A closed app is no
  longer woken; it catches up when you open it.
- A computer with its own relay, or any other connection you chose, stays as it is.

## 0.8.264

- The queue limits status reads, backs off after errors and records Windows journal updates without
  truncating an intact file. Waiting tasks keep their original route when a computer changes networks.
- Managed requests use a signed computer ticket. Existing paired phones can keep their current route.
  Computers with direct connections refresh an unchanged address every five minutes while active and
  every eight minutes while away.
- If the running helper comes from a development checkout, the update message explains how to switch
  to the packaged helper after active tasks finish.

## 0.8.263

- **A deleted folder leaves the choice.** The computer checks that the folders of its Meshes are still
  there. One that is gone is no longer offered for a new task or a move, and comes back when it does.
- **A moved task starts with your comment.** What you write in the transfer form is the first message of
  the new chat, and the agent starts with it at once. Before, it waited until you wrote again.
- **A moved task is one chat.** While Claude worked on its first answer, the list showed the task twice,
  and the agent's questions came from the second one. They now come from the moved chat, and that
  chat's approval mode and pause apply to the agent.

## 0.8.262

- **ZIP archives open on the phone.** An archive in a chat's workspace is listed like a folder, and only
  the file you open is read from it. Pictures, PDF and office files open too; any of them, or the whole
  archive up to 100 MB, can be saved. The app needs this version on the computer for that.
- **A stalled relay link and a full disk no longer stop the computer.** The monitor reconnects by itself
  and goes on when there is space again.

## Up to 0.8.261

- **`granttap relay` says what our server is for.** It takes up to two devices and two computers per
  account and can be slow. The command now names that limit and shows how to move to a relay you run
  yourself, where the limit does not apply.
- **What you pay for, in one place.** The README describes the single purchase of the app instead of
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

## Earlier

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
