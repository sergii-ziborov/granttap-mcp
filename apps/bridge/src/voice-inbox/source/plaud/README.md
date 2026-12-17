# PLAUD source

`importer.ts` is PLAUD as a `RecordingSource`; `connection.ts` calls the MCP tools under the stored
sign-in, `oauth.ts` signs in, and `secrets.ts` keeps the sign-in in the macOS Keychain. `shape.ts`
describes an MCP answer by shape alone; `scripts/diagnostics/plaud-probe.ts` uses it to record what the
server offers. `tests/fixtures` holds what a live run on 2026-12-17 returned (server 0.3.14): the tool
catalog, condensed, and one answer of each tool, as field names and kinds only.

## How the importer reads

- Listing reads every page of the last 15 days (`date_from`, at most 10 pages of 50) and sorts by
  recording time itself, so it does not depend on the order PLAUD returns pages in. Recordings made
  before the source was connected are only listed for review.
- A new recording is first checked by its opening alone: one `get_transcript` page of 30 lines, without
  the note. Only when it opens with a start phrase (`../../README.md`) are the note and the whole
  transcript read; an ordinary meeting is never read further.
- A recording's note is the newest one carrying the task block, else the newest with any text; the
  transcript is every page of the `transaction` block (at most 200), incomplete when PLAUD says so or
  the cap is hit. The labelled `speaker` wins over `original_speaker`.
- Times are milliseconds: a live 24-second recording ended its last line at 21870. The answer's
  `source.range.unit` (`items`) describes the page range, not time.
- Only `get_current_user`, `list_files`, `get_note` and `get_transcript` are ever called. A failure
  leaves by kind (`auth`, `forbidden`, `rate_limited`, `server`, `network`); a background pass that would
  need a new sign-in never opens a browser and reports `auth`, so the owner reconnects.
- The sign-in (client registration and tokens) is one Keychain secret, written in base64 chunks through
  `security -i` on stdin, never in a process argument or a file.

## Seen live

- Sign-in: the server publishes OAuth metadata, accepts dynamic client registration with a loopback
  redirect (`127.0.0.1`, any port) and PKCE S256, with a `resource` parameter and no scope requested.
- Tools: `get_current_user`, `list_files`, `get_file`, `get_note`, `get_transcript`, all marked
  read-only. Data is in `structuredContent`; `content[].text` is a readable rendering of it.
- `list_files`: pages by `page` and `page_size` (10 to 100), optional `date_from`/`date_to`
  (`YYYY-MM-DD`, the server's time zone). Rows carry `id`, `name`, `created_at`, `start_at`, `duration`.
  There is no total and no next marker, and pages are not a stable snapshot: read until a page brings
  nothing new, as `sync/poller.ts` already does.
- `get_note`: every exposed note, each with its kind, tab name, title, body (`data_content`),
  `processing_state` and `version_ms`. A recording can have several: the task block is looked for in each.
- Recordings made on the device reach the MCP listing only after the device syncs: two test recordings
  appeared about 15 and 60 minutes after they were made.
- `get_transcript`: the `transaction` block by default (`transaction_polish` is the cleaned one), a page
  of segments at a time with `next_cursor`, `complete`, `total` and a `content_fingerprint`. A segment
  has `segment_uid`, `speaker` (the labelled name), `original_speaker`, `start_time`, `end_time` and
  `content`.
- `get_file` hands out a signed link to the audio (`presigned_url`, valid 24 hours) and links to every
  block. The importer never calls it; the probe no longer does either.
- `get_current_user` returns ids, region, scope and an `authorization` field. Only a hash of the user id
  is kept; nothing else of it is stored or logged.

## Still open

- The values of the processing states (`processing_status` read `unknown` on finished recordings).
- Whether a note keeps the template's markers and JSON intact, with several summaries, a request after
  the first minute, a correction at the end and a regenerated summary. This needs the template set up
  in PLAUD and test recordings.
- The order of `list_files` (newest first is assumed), rate limits, and token refresh in the background.

License: first-party code is under the GrantTap Commercial Source License in the repository LICENSE.
