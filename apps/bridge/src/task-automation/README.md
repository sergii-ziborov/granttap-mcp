# Task automation

Public entry: `index.ts`. A fresh controller command may authorize automation
for one native execution, bound to its Project and current governance revision.
The grant is durable, independently removable, and stops applying when the
execution's Project or governance revision changes. Existing ordinary session
overrides remain bounded by the Project rule.

A chat grant can answer a verified ASK. Global and Project DENY, an unavailable
governance engine, paused automation, and disabled capabilities retain priority.
This changes no machine default or other chat. Tests live in `tests/`.

A rule chosen from a waiting request's details also answers that request
when the rule covers its action (`releaseGrantedApproval`). The person saw
exactly that request, so this is their answer, not a grant for a new call.
Its waiting hook reads the allow from the shared registry and the phone
closes the card. A rule that does not cover the action, one set without
naming a request, and questions keep waiting for the person.

License: GrantTap Commercial Source License; see the repository LICENSE.
