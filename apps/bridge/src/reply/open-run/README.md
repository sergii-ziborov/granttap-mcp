# A running Claude chat takes the next message

Public entry: `index.ts`; `settings.ts` says whether a chat's process can take a message now, `output.ts` reads what
the process writes.

A phone message to a Claude chat runs as `claude -p`. A turn that leaves background work (a test run, an agent) keeps
that process alive after its answer. Up to 0.8.259 the next message waited for the work to end, or stopped it ten
minutes after the turn: on 28 December 2026 three short questions waited nine minutes behind a test run, and the
test run was lost.

## What happens

- The process starts with `--input-format stream-json` and gets its prompt through its input, which stays open.
- When a turn has ended and background work is left, the queue hands the next message to the same process
  (`takesMessage` in `../../task-dispatch/worker/readiness.ts`). It is answered at once and the work goes on.
- A message the person sent with **Send now** does not wait for the turn to end either. Claude Code reads it after
  the command it is at, answers it and goes on with its work; a turn without commands reads it once it ended. It
  counts as delivered when the process reads it, and the turn keeps its one result. A message that needs another
  mode, model or MCP choice than the turn runs with waits for the turn, and so does an ordinary queued message.
  On 28 December 2026 messages waited 7 to 35 minutes behind a working agent, also after Send now.
- A model, mode or effort chosen for that message is set in the process first. Bypass permissions can be entered only
  by a process started with it; a refused setting gives the message a run of its own.
- One message at a time. While it is being answered the chat's next message stays in the queue, where it can still be
  edited and reordered. A pause holds messages as before; Stop ends the process.
- Without background work the input closes with the turn and the process ends. With it, the input closes two hours
  after the last turn, Claude Code's ceiling for background agents (`../background-wait`).
- The run's own answer is its last `result` before the first message handed to it. A message the process never read
  is run again as usual; one it took is never sent twice.
- The input is a pipe, so it closes when this monitor is replaced: the process finishes what it does and ends, and
  the new monitor treats the chat as before. An update waits while a handed message is being answered.

A run in an account's pod still gets its prompt as an argument.

Tests: `tests/open-run.test.ts`, with a stand-in that behaves as Claude Code 2.1.357 was measured.

License: GrantTap Commercial Source License; see the repository LICENSE.
