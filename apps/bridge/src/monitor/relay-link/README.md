# Monitor connection recovery

The installed monitor uses watchStorage from index.ts when a phone request
or a catalog update fails with ENOSPC or EDQUOT. It checks the configuration
volume every 30 seconds while blocked. With 64 MiB free, it tries a private
4 KiB write, closes and removes the probe, then requests a fresh connection.
The five minute cooldown limits repeated quota failures. A connection that
has already been replaced, or a monitor that has shut down, cancels its check.

A new subscription gives the relay a chance to deliver outstanding requests
within their original lifetimes. This code never submits a user message,
changes an acknowledgement or restarts an agent. Expired attachments can
still require a new upload. The ordinary link restart budget remains separate.

This module uses the repository GrantTap Commercial Source License.
