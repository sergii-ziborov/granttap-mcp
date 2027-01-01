import {
  chooseGrantTapRelay, chooseOwnRelay, currentRelay, isLoopbackRelay, type RelayAddress,
} from "../../../device-network/relay-address";
import { readNetworkSettings } from "../../../device-network/settings";
import { reloadMonitorHelper } from "../../../install";
import { isMachineConfigured } from "../../../../../mcp/src/status/pairing-status";
import { installHttpMcpService } from "../../../../../mcp/src/http-service";

const USAGE = "Usage: granttap relay [set <wss-url> | default]\n";

const NAMES = {
  granttap: "GrantTap's server: sign-in and sealed addresses, no messages",
  own: "your own relay",
  direct: "phones connect to this computer itself; the server only keeps its sealed address",
} as const;

function describe(relay: RelayAddress): string {
  return `Relay               ${relay.address} (${NAMES[relay.kind]})`;
}

/** How a phone gets here without a relay in between, the server's limit, and the way past both. */
function directAccess(relay: RelayAddress): string[] {
  if (relay.kind === "own") return [];
  return [
    ...(relay.kind === "direct"
      ? [`On the same network a phone connects by itself, to port ${readNetworkSettings().port}.`]
      : ["The GrantTap helper on this computer starts serving phones itself when it runs next."]),
    "Away from home it connects by itself through most routers. Where a network refuses that,",
    "open that port on your router, or run a relay of your own.",
    "GrantTap's server takes up to 2 devices and 2 computers per account.",
    "For more, run your own and enter it here: granttap relay set wss://relay.example.com",
    "How to: https://github.com/sergii-ziborov/granttap-relay/tree/main/selfhost",
  ];
}

function same(before: RelayAddress, after: RelayAddress): boolean {
  return before.kind === after.kind && before.address === after.address;
}

/** The running helper and MCP service hold a connection to the earlier relay until they restart. */
function restart(): string[] {
  if (process.env.GRANTTAP_SKIP_HOOKS === "1" || !isMachineConfigured()) return [];
  return [reloadMonitorHelper(), installHttpMcpService({ forceReload: true })]
    .flatMap(result => result?.status === "manual"
      ? [`Background connection needs attention: ${result.detail} Run granttap setup.`] : []);
}

function nextSteps(relay: RelayAddress): string[] {
  if (!isMachineConfigured()) return ["Pair a phone on it: granttap phone add"];
  return [
    "Phones and other computers paired with this one stay on the earlier relay until they are changed too:",
    `  - on the phone: Computers → this computer → Details → Relay, enter ${relay.address}`,
    "  - or show a new QR for the same phone: granttap phone reconnect",
  ];
}

async function main(args: string[]): Promise<number> {
  const [action, address] = args;
  if (args.length === 1 && ["--help", "-h"].includes(action!)) { process.stdout.write(USAGE); return 0; }
  if (args.length === 0) {
    const relay = currentRelay();
    process.stdout.write(`${[describe(relay), ...directAccess(relay)].join("\n")}\n`);
    return 0;
  }
  if (!(action === "set" && address && args.length === 2) && !(action === "default" && args.length === 1)) {
    process.stderr.write(USAGE);
    return 1;
  }
  const before = currentRelay();
  const relay = action === "set" ? await chooseOwnRelay(address!) : chooseGrantTapRelay();
  if (same(before, relay)) {
    process.stdout.write(`${describe(relay)}\nNothing changed.\n`);
    return 0;
  }
  process.stdout.write([
    describe(relay),
    ...(isLoopbackRelay(relay.address)
      ? ["A phone cannot reach this address. Put a TLS address in front of the relay for phones."] : []),
    ...(relay.kind === "own"
      ? ["Your relay has no Apple push key, so a closed app is not woken: messages arrive when GrantTap is opened."] : []),
    ...restart(),
    "",
    ...nextSteps(relay),
    "",
  ].join("\n"));
  return 0;
}

void main(process.argv.slice(2)).then(code => { process.exitCode = code; }, (error: unknown) => {
  process.stderr.write(`GrantTap relay was not changed: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
