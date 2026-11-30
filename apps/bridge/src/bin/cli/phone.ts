import QRCode from "qrcode";
import { loadConfig } from "../../config";
import { reloadPairingHelper } from "../../install";
import { createOneTimePairing, DEFAULT_RELAY, PAIRING_CODE_TTL_MINUTES } from "../../pairing";
import { isMachineConfigured, readOnlyMachineConfigPath } from "../../../../mcp/src/status/pairing-status";
import { installHttpMcpService } from "../../../../mcp/src/http-service";
import { waitForQrScan } from "./terminal-qr/scan";

// Direct invocation may retain the `phone` route; the published launcher strips it.
const mode = process.argv[2] === "phone" ? process.argv[3] : process.argv[2];

/** Ctrl+C (or the launcher's SIGTERM) stops the wait for the scan; the QR itself stays valid. */
function stopOnInterrupt(): { signal: AbortSignal; release: () => void } {
  const stop = new AbortController();
  const abort = (): void => stop.abort();
  process.once("SIGINT", abort);
  process.once("SIGTERM", abort);
  return { signal: stop.signal, release: () => { process.off("SIGINT", abort); process.off("SIGTERM", abort); } };
}

async function main(): Promise<number> {
  if (mode !== "add" && mode !== "reconnect") {
    process.stderr.write("Usage: granttap phone add|reconnect\n");
    return 1;
  }
  if (!process.stdout.isTTY) {
    process.stderr.write("Open an interactive terminal and run this command yourself; the private pairing QR is never written to agent logs.\n");
    return 1;
  }
  const paired = isMachineConfigured();
  if (!paired && mode === "reconnect") {
    process.stderr.write("This computer has no saved pairing. Run granttap phone add instead.\n");
    return 1;
  }
  const relay = paired ? loadConfig(readOnlyMachineConfigPath()).relayUrl : DEFAULT_RELAY;
  const startedAt = Date.now();
  const result = await createOneTimePairing(relay, {
    addController: paired && mode === "add",
    installHooks: false,
  });
  const helper = reloadPairingHelper({ firstPairing: !paired });
  const mcp = installHttpMcpService({ forceReload: true });
  const qr = await QRCode.toString(result.qrPayload, {
    type: "terminal", small: true, errorCorrectionLevel: "L",
  });
  process.stdout.write([
    "",
    mode === "add" ? "Add a controller iPhone or iPad" : "Reconnect the same controller phone",
    "Open GrantTap on the phone → Devices → Add a device (Scan QR).",
    "",
    qr,
    "",
    `The QR expires in ${PAIRING_CODE_TTL_MINUTES} minutes. Never paste it into chat.`,
    ...(result.account.grant ? ["The scan pairs the phone and, with a GrantTap app that has QR sign-in, signs in with "
      + "no passkey; with an older app it only pairs (then run granttap sign-in). Show the QR only to the person at "
      + "this computer."] : []),
    ...[helper, mcp].flatMap(result => result?.status === "manual"
      ? [`Background connection needs attention: ${result.detail} Run granttap setup after scanning.`] : []),
    "",
  ].join("\n"));
  const interrupt = stopOnInterrupt();
  try {
    // A first pairing that was not scanned is offered again by reconnect; an added phone gets a new key with add.
    return await waitForQrScan(result, startedAt + PAIRING_CODE_TTL_MINUTES * 60_000, {
      account: result.account, again: `granttap phone ${!paired || mode === "reconnect" ? "reconnect" : "add"}`,
      write: text => { process.stdout.write(text); }, signal: interrupt.signal,
    });
  } finally { interrupt.release(); }
}

// The exit code is set, not forced: a terminal on Windows writes asynchronously, so the last lines still show.
void main().then(code => { process.exitCode = code; }, (error: unknown) => {
  process.stderr.write(`GrantTap could not issue a phone QR: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
