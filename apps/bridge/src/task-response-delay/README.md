# Delayed task responses

The monitor checks the provider's open turn after 30 minutes without a final response.
A restart is suggested only after 30 minutes without recorded activity. Holds,
approval waits, ended turns and nested runs do not produce these notices. A
notice reaches every authorized controller ahead of catalogs but raises no relay
wake alert: that alert is kept for decisions (see `packages/core/outbound-scheduler`).
Delivery is tracked per chat, turn and escalation. No native turn is
started, stopped or resumed by this check.

Licensed under the [GrantTap Commercial Source License](../../../../LICENSE).
