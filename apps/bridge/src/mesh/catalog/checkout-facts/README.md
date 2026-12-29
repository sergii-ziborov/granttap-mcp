# Checkout facts

Public entry: `createCheckoutFacts`, used by `inspectRepositoryAsync`. It keeps what
Git said about a folder (root, commit, branch, origin) and asks Git again only when
the files those facts come from changed: `HEAD`, the checked-out branch, `packed-refs`,
the repository's configuration and the person's `.gitconfig`. A folder outside any
repository is remembered as such until a `.git` appears in it or above it.

Nothing is reused when the files cannot tell (a bare or reftable repository), when Git
did not answer in time, or after ten minutes. Uncommitted work is never kept here.
Transfers and Git operations keep their own fresh reading (`inspectRepository`).

Tests in `tests/` use real repositories and linked worktrees.

License: GrantTap Commercial Source License in the repository LICENSE.
