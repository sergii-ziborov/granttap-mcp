# Linux background services

`index.ts` owns the two GrantTap per-user systemd units. Setup installs the
monitor and loopback MCP service into the current user's unit directory and
starts only those named units. Existing foreign units and symlinked unit files
are refused. A failed repair restores the prior owned definition and its
enabled/running state where the user manager remains reachable.

No root installation, system service, lingering setting or unrelated unit is
changed. Systems without a reachable user systemd manager keep an explicit
manual state rather than claiming background sync is running. The service runs
while that user session exists; administrators can configure lingering outside
GrantTap if unattended operation after logout is needed. A run from npm's
temporary `npx` cache is not installed: its reason tells the person to run
`npm install -g granttap-mcp` and `granttap setup`.

`ExecStart=` and `Environment=` values are quoted, percent specifiers are
escaped, environment expansion is disabled in ExecStart and no shell interprets
the command. `WorkingDirectory=` is written literally: systemd does not unquote
it, and a quoted path is not absolute, a fatal setting that keeps the unit from
loading. Line breaks and edge whitespace in it are refused. Both services load
the persisted Engine declaration through the shared launcher preload.

Both units restart always, with no start limit, as the macOS LaunchAgents keep
their jobs alive: the launcher exits 0 when an automatic runtime update takes
over and the monitor exits 0 to reread a pairing, and the installer's own
restarts would otherwise count towards a limit. The pause before a restart
matches the LaunchAgents' throttle: 5 seconds for the monitor, 30 for the MCP
service.

`GRANTTAP_SKIP_LAUNCHCTL=1`, the switch the test suite sets, writes the unit as
setup would but reaches no user manager. `tests/service.test.ts` covers the
definition and installer with a fake `systemctl`; `tests/verify.test.ts` runs
`systemd-analyze verify` on both units where systemd is available.

License: GrantTap Commercial Source License, in the repository-root `LICENSE`.
