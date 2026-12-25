# Settled usage

Tool and account usage of a chat is read from its whole transcript. A chat that is idle and has not moved since the
last reading gives the same answer, so it is kept by `lastActivityAt` for up to 512 chats and read again after 15
minutes, or when a total that depends on the time of day has expired. A working chat is always read.

## License

Licensed under the GrantTap Commercial Source License. See LICENSE and NOTICE.
