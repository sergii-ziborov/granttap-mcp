# Computer status

[`handleDeviceManagement`](index.ts) checks the controller, room, computer and request before
answering. A status request gets two private replies on the existing connection.

1. The running reply identifies the MCP and the locally installed agents. It starts no provider
   processes. It marks sign-in as unknown for installed agents and cache sizes as unmeasured.
   Its snapshot uses the runtime start time so the phone retains any newer complete reading.
2. The completed reply includes provider checks, measured cache sizes when available, the
   requesting phone's view of its devices, and the other details in [computer controls](../../../../docs/device-management.md).

The monitor acknowledges a status request after the first write succeeds. Each encrypted status
snapshot can wait up to one minute for the requesting phone to reconnect and acknowledge it.
Sign-in responses and changes, including recovered operation results, stay ephemeral.
Set `GRANTTAP_STATUS_DIAGNOSTICS=1` to log processing times and delivery stages without identifiers or payloads.

Repeating an identical status request while checks run returns its current progress. A repeated
mutation still waits for the original operation. The [first status test](tests/status/first-status.test.ts)
holds the update registry open and checks both answers without a live pairing.

Licensed under the GrantTap Commercial Source License. See LICENSE and NOTICE.

## Updating the computer helper

A development checkout cannot update itself from the phone. After active tasks finish, run
`npm install -g granttap-mcp@latest` followed by `granttap setup` on the computer under
the same user account. Setup can restart the helper. Keep the existing phone pairing.

The phone distinguishes an already current release from a verified selection that
still needs activation. A busy installer, a service restriction or a rejected release
returns a failure. Turning off automatic updates in preferences still permits manual checks.
