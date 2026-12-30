# Monitor catalog

The public entry point is index.ts. Each session monitor owns a catalogHistory
reader. Concurrent reads share a scan. Ordinary ticks reuse the result for
one minute and an explicit refresh can request a fresh scan. monitorSnapshot
combines current sessions with the requested history, permissions, skills and
agent availability before the monitor publishes a transient catalog.

This module uses the repository GrantTap Commercial Source License.
