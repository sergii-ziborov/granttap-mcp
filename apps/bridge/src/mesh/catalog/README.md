# Session repository catalog

Public entry point: `index.ts`. The catalog inspects Git facts, joins provider
sessions to stable Tasks, and records endpoint bindings and execution history.

An execution may discover a checkout after its Task started in a non-Git parent
workspace. The catalog retains the Task and Project identity and records the
observed repository on its execution. An observation does not grant Project
membership or prove a code dependency. A local repository without a remote is
bound to the parent folder's Mesh as before; one with its own remote is not
(`local-remote/folder-meshes.ts`), and a binding an older runtime made for it
there is taken out with a removal record. Apple clients partition workspace Tasks
using those observations without moving them between access scopes.

For Codex chats opened outside a Git checkout, the catalog also records the
repositories verified from completed edits. These stay attached to the execution
even when newer turns change repositories. One discovered checkout can surface
under its own Mesh while routing and history stay with the original Task.
Every edited checkout can start new Tasks from its existing Mesh or a newly
registered Mesh with an endpoint binding for its Git root.

A chat another chat started (`startedBy`) whose folder is no checkout of its
own is placed in its parent's Mesh and binds nothing for its folder; parents are
linked first within a batch
([chats started by another chat](../../started-by/README.md)).

A chat the person put in another Mesh from the phone (`mesh.chat.move`, kept in
`chat-meshes.json` by [`../chat-placement`](../chat-placement/index.ts)) is placed
there on every reading, ahead of its folder's and its parent's Mesh. Its folder
binds nothing there and its repository keeps its own Mesh; the execution names
the chosen Mesh's repository unless the chat's own is bound there, so the phone
does not file the Task back. Naming the folder's Mesh takes the chat home, to the
Task it had before.

A move may name a repository that has no Mesh here yet, from the list
`mesh.chat.folders` answers ([`folders.ts`](../chat-placement/folders.ts)): the
checkout the chat works in, and those right in its folder. That repository gets
its Mesh as a chat run in it would have made it, its checkout bound there, and
the chat goes to it. A chat begun in `~/dev` that worked on `~/dev/pythilo` had
no Pythilo Mesh to go to (2 December 2026).

A chat kept in its Task's Mesh while it works in another repository with its own
remote does not bind that repository there, unless the person put it there: the
execution names it, and it keeps its own Mesh. A repository this computer took
out of a folder Mesh so that it would have its own, and that such a chat bound
into another repository's Mesh before 0.8.232, is taken back out, with a removal
record. A chat the phone started leaves a Mesh of another repository that is
not the Mesh the phone started it in, and a run another chat started leaves one
its repository was taken out of; each goes to its repository's Mesh. Two
Pythilo chats begun from the phone in `~/dev` stayed in GrantTap's Mesh after
0.8.228 let go of the chat guessed to have started them, and bound Pythilo there
(`tests/stray-repositories.test.ts`). A chat the person drives keeps its Task
wherever it works.

A folder can be deleted while its Mesh lives on: a cleaned temporary folder, a
removed worktree, an unplugged disk. The monitor asks about every folder this
computer offers on each reading ([`folder-presence`](folder-presence/index.ts)).
One that is gone has its binding marked unavailable, so the phone no longer
offers it for a new Task, and a Task sent there is refused with the choice of
another folder. Its Mesh keeps its tasks, and the folder is offered again when it
is back. A folder that cannot be read is not taken for gone. A chat in a folder
that is gone founds no Mesh. A phone was offered `/private/tmp/…` checkouts days
after they were cleaned away (31 December 2026).

Git facts are shared only within one catalog batch. The next reading refreshes
the root, origin, worktree, and revision, including a workspace which becomes an
empty Git repository before its first commit or later gains an origin. Neither
negative probes nor old repository identities persist across refreshes.

Behavior tests: `tests/agentic/codex-workspace-binding.test.ts` and
`tests/project/project-mesh-core.test.ts`.

## Background Graph admission

`inspectRepositoryAsync` provides the same repository facts without blocking
relay callbacks. Native Git subprocesses are limited to two across the process.
Concurrent inspections of the same path share their in-flight result; a later
inspection verifies the checkout again. Missing Git facts remain unknown.

Tests for asynchronous inspection live in `tests/`; Graph admission also has
`runtime/graph/tests/responsiveness/checkout-inspection.test.ts`.

## License

GrantTap Commercial Source License. See [LICENSE](../../../../../LICENSE).
