# Phone requests

The entry point is index.ts. listenToPhones connects the monitor router to
the active relay client. Only the lease holder reports unanswered requests.
The dedicated monitor can register a storage recovery watch. A request its
handler failed to process returns false so that it remains unacknowledged.
monitorWork and updateBlockers track when the monitor can hand work over.

This module uses the repository GrantTap Commercial Source License.
