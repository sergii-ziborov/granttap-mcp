# Desktop device network

`DesktopNetworkController` exposes bounded status, configuration and own-relay
installation/start/stop through the same-user desktop channel. It is not a
remotely callable provider MCP tool. The native Mac app handles the purchased
Mac entitlement before offering administration.

Every answer is `{ operation, settings, ownRelay, localEndpoint }`, where
`localEndpoint` is `{ enabled, listening, port, relayPort, tlsSha256,
candidates, error?, updatedAt? }` from the monitor that serves this computer's
endpoint. `desktop.network_configure` with `mode: "directLocal"` (optional
`endpoint`) turns that endpoint on; it refuses until the own relay is
installed, and stops a running relay so the restarted monitor starts it again
on `port + 1`. `desktop.own_relay` `start` uses that same loopback port.

The relay is obtained from one exact public Git commit, installed without npm
package lifecycle scripts and keeps its own SQLite database. Existing source
or installations are retained instead of silently overwritten. The relay binds
loopback. In `direct` the user supplies a TLS proxy, VPN or reachable TLS
address; in `directLocal` the monitor puts its own TLS listener in front of it.
It is never advertised as automatically bypassing a router or firewall.
Stopping checks the owned command path and never signals an unrelated reused
PID.

Controller behavior tests live in `tests/`; runtime and installation behavior
tests are beside `bridge/src/device-network`.

This runtime module is covered by the [GrantTap Commercial Source License](../../../../../LICENSE).
