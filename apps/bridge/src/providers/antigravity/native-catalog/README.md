# Antigravity App and IDE catalog

The Antigravity adapter calls this module's public entry point, `index.ts`,
to discover local App and IDE conversations and refresh an individual row.

The reader follows Google's documented transcript layout for the two desktop
surfaces. It reads a bounded tail when the file changes and consumes only step
status and time. A fresh RUNNING step is evidence of work. The catalog title
identifies the provider surface and the native conversation ID. Only the
GrantTap-managed adapter provides transcript paging and replies.

[Google Antigravity hook metadata](https://antigravity.google/docs/hooks/#common-input-fields)

Licensed under the [GrantTap Commercial Source License](../../../../../../LICENSE).
