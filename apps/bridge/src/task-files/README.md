# Task files

`readTaskWorkspace` reads a directory page or a bounded UTF-8 file from the exact
native execution workspace. It accepts relative paths, resolves symlinks inside
that workspace, and rejects credentials, traversal and external paths. The
viewer performs no writes, shell operations, model calls or provider actions.

`publishTaskWorkspace` resolves the execution through the computer's published
catalog and returns an authenticated task-encrypted reply to the requesting
controller. The local Mac counterpart validates Project, Task and Execution
identity before using the same reader. Directory pages contain at most 200
entries; file previews contain at most 128 KiB and explicitly mark truncation.

A ZIP archive (`archive.ts`) reads like a folder: `directory` on it lists its files,
and a path that continues inside it returns that one file, so a phone never needs the
whole archive to look at a picture. Names that leave the archive, encrypted entries and
macOS service copies are not offered; one entry is read up to 32 MB.

The `data` mode returns the bytes of any admitted file, up to 100 MB, in pieces of
128 KiB with its full size, for previews of pictures and documents and for saving a copy.
The same protected names are refused as for text.

Module tests cover real files, nested directories, boundaries and pagination.

This module uses the repository GrantTap Commercial Source License.
