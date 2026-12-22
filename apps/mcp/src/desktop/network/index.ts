import { OwnRelay } from "../../../../bridge/src/device-network/own-relay";
import { localRelayPort, readNetworkSettings, validateNetworkSettings, writeNetworkSettings }
  from "../../../../bridge/src/device-network/settings";
import { readLocalEndpointStatus, type LocalEndpointStatus } from "../../../../bridge/src/device-network/local-endpoint/status";
import { reloadMonitorHelper } from "../../../../bridge/src/install";

type Relay = Pick<OwnRelay, "install" | "start" | "stop" | "status" | "installed">;

/** Same-user desktop administrative surface; never exposed as a remote provider tool. */
export class DesktopNetworkController {
  constructor(private readonly relay: Relay = new OwnRelay(), private readonly changed: () => void = () => {},
    private readonly localStatus: typeof readLocalEndpointStatus = readLocalEndpointStatus) {}

  private async view(operation: string): Promise<{ operation: string; settings: unknown; ownRelay: unknown;
    localEndpoint: LocalEndpointStatus }> {
    const settings = readNetworkSettings();
    return { operation, settings, ownRelay: await this.relay.status(), localEndpoint: this.localStatus(settings) };
  }

  async read(operation: string, input: unknown): Promise<unknown> {
    const request = input as Record<string, unknown> | undefined;
    if (operation === "desktop.network_configure") {
      const next = validateNetworkSettings({ mode: request?.mode,
        endpoint: request?.endpoint ?? "", port: Number(request?.port) });
      if (next.mode === "directLocal") {
        if (!this.relay.installed()) throw new Error("Install your own relay before this computer serves its endpoint");
        // The restarted monitor starts the relay again on the loopback port next to the TLS listener.
        if ((await this.relay.status()).running) await this.relay.stop();
      }
      writeNetworkSettings(next);
      reloadMonitorHelper();
      this.changed();
      return this.view(operation);
    }
    if (operation === "desktop.own_relay") {
      switch (request?.action) {
        case "install": await this.relay.install(); break;
        case "start": await this.relay.start(localRelayPort(readNetworkSettings())); break;
        case "stop": await this.relay.stop(); break;
        default: throw new Error("Choose install, start or stop for your own relay");
      }
    } else if (operation !== "desktop.network_status") return undefined;
    return this.view(operation);
  }
}
