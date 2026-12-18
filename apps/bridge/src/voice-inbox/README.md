# Voice Inbox

`index.ts` is the public entry point. A recorded conversation becomes drafts for coding agents that
the owner confirms on their devices; an agent receives only the text the owner approved. A recorder's
summary may end with a task block between `GRANTTAP_TASKS_V1_BEGIN` and `GRANTTAP_TASKS_V1_END`
(`template/plaud-v1.ts` is the text to paste into a PLAUD summary template). GrantTap checks every
claim of that block against the transcript, works out the agent and the Project, and asks.

## From a recording to a card

`prepareRecording(material, settings)` is pure: it saves, sends and reads nothing.

1. `reconcile/` reads the block (bounded: 128 KiB, 50 events, depth 6), anchors each quote in the
   transcript and compares it with what `extraction/` heard: requests addressed to an assistant, changes
   of recipient, withdrawals, constraints such as "do not edit", and dependencies. A recording is read
   `full` (block and transcript), `transcript` only, `note` only (unverified), or not at all yet.
2. `drafts/` folds requests and their corrections into drafts and groups dependent steps. Requests in
   another voice, and requests to change policy, pairing or access, are excluded, never queued.
3. `routing/` resolves the agent (an explicit choice, a Project alias, an alias, then Claude, Codex,
   Cursor or Grok by name) and the Project. GPT is never guessed; Gemini and Qwen are never mapped to
   another provider. A Project name misheard by one letter ("Кабрикса" for "Крабрикс", names of six
   letters or more) is taken as a guess, `project_guessed`, which the owner checks; an exact name always
   wins. A Latin name is also matched by how it sounds in Russian, so the folder `crabrix` is found from
   "в Крабриксе" and `GopherForge` from "в гоферфордже". The computer is the one said after "на" by name, alias or kind ("на Студии", "на ноуте"), else
   the only one with the Project's folder, else the default; a model ("в Опусе", "GPT 5.5") and an effort
   ("с высоким effort", "на максималках") are taken only from what that computer advertises. What it
   cannot settle stays for the owner to choose.

A draft is `ready`, `waiting` for an earlier step, `needs_selection`, `needs_review`, `blocked`,
`cancelled`, a `suggestion` or `knowledge`. Only a ready card can run.

## Store, decisions and sync

`store/` keeps one sealed file per account and source (the key in the Keychain, `security` reads it from
stdin, never from arguments). It holds drafts with short evidence quotes, decisions and an outbox,
never meeting text. Re-reading a recording keeps card ids and revisions, keeps the owner's edits and
never revives a decided card. When the owner's device sends new routing settings, and on every pass, the
cards still waiting on the owner are routed again by them (`rerouteDrafts`), so a card read before the
device sent its Projects gets one; a card changed by hand or decided keeps what the owner chose.

`decide` and `editDraft` are compare-and-swap commands: each names the revision, epoch and digest the
screen showed, and a repeated command gets the same answer. One Run reserves exactly one outbox
operation; an operation that may have left before a restart becomes `unknown` and is never resent
automatically. A claim only the summary made can run once the owner rewrote and confirmed it.

`sync/` polls a `RecordingSource` (one pass at a time, on the leader only, with backoff up to 30
minutes). Recordings that existed when the source was connected, or carry no date, are listed for
review and never turned into tasks.

A new recording is read for tasks only when it opens with a start phrase (`extraction/opening.ts`):
"ГрантТап, задачи", "Задачи для агентов", "GrantTap, tasks" or "Tasks for agents" by default, or the
person's own (`startPhrases` in the settings; an empty list reads every recording). The first half
minute after the first words is checked (the first five lines when the transcript has no times), with
a slip of one letter in six forgiven, since speech recognition mangles names. Without the phrase only
that opening was read: the recording is kept as `skipped`, its summary and the rest are never read.
It is checked again for six hours, so a phrase misheard and corrected in the recorder still counts.
The phrase is cut out before reading, so it never becomes a card or a quote. A default phrase may also
name the agent ("Задача для Клода", "Task for Codex"): then the agent's name takes the phrase's place, so
the cards go to it even when the recorder misheard the name ("Задача для флора"). Such a phrase counts
only when the name ends a word, so "Задача для команды" opens nothing. When several phrases fit, the
closest one wins.

After the phrase the person said these are tasks, so free wording counts too (`extraction/loose.ts`): an
agent named anywhere ("для агента Клода", "Привет, Клауд!") takes the commands the same voice says next,
and an imperative anywhere in a sentence, "давай ты …" or an infinitive is a command, unless it is a
purpose ("чтобы проверить"), negated, after a past-tense verb or a withdrawal. A line that stops
mid-sentence goes on in the next one, and so does a next line that points back at the request with
its own words ("…переотправить его"), unless it is said as the next step ("потом"). What the same voice
said just before a request, in that line or the one before, without naming an agent or asking ("Смотри,
у нас есть Крабрикс, и у него падает сборка"), goes into the card as its background, so the agent knows
what it is about and the Project named there is found; it goes to that one request only. The quote
stays the request itself. Such a card carries `loose_wording`, so it needs review: the
person confirms the text before it can run. Without the phrase only "Agent, do this" counts, as before.
In either case a sentence made only of words said around a task ("Что нужно сделать?", "Ну что, давай.",
"Спасибо!") is no part of it: it neither joins the request nor ends it.

## On the owner's devices

`service/` runs in the persistent monitor, never in a session MCP server: a pass about every minute
while PLAUD is connected on this computer, and the answers to the owner's paired devices
(`voice.source.manage`, `voice.inbox.settings`, list, detail, decide, edit, delivery). Connect started
on a device opens the PLAUD page there as a `signin.request`; its redirect comes back as a
`signin.result` and is replayed to the loopback port waiting here, so tokens never leave the computer.
The device sends the routing settings (computers, their models, Projects, voice names), runs a card
by sending an ordinary task to the chosen computer, and reports the delivery back. With no voice set
up, whoever said the start phrase counts as the owner and each card carries `owner_assumed`.

## Trying it offline

```
granttap internal voice-dry-run --transcript meeting.json --owner "My voice" [--note summary.txt]
  [--settings settings.json] [--json]
```

The transcript is a list of `{speaker, start, text}` lines (start in seconds); settings may name
`projects`, `aliases`, `available` agents and `startPhrases`. It prints the cards the recording would
make and whether it opens with a start phrase.

```
granttap internal voice-plaud connect | sync | status | disconnect
  [--owner "My voice"]... [--start-phrase "Задачи для агентов"]... [--settings settings.json] [--show]
```

`connect` signs in to PLAUD in the browser; `sync` runs one pass into the sealed store (the first one
only records what already exists); `status` lists recordings and cards, with their text on `--show`.

License: first-party code is under the GrantTap Commercial Source License in the repository LICENSE.
