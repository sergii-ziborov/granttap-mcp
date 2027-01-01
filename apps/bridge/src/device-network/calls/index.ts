import type { PeerConfig } from "../../../../../packages/core/relay-client";
import { peerPublicKeys } from "../../../../../packages/core/crypto";
import { admittedRoomFetch } from "../../managed-admission";
import { controllerPeerGate } from "../../pairing/controllers";
import { openCall, type Call, type SealedCall } from "./call";
import { dial } from "./dial";

/** The server writes an empty line every 45 seconds; two missing ones mean the connection is gone. */
const SILENCE_MS = 100_000;
const FIRST_WAIT_MS = 15_000;
const LONGEST_WAIT_MS = 10 * 60_000;
const MAX_LINE = 8_192;

export type CallsOptions = {
  listener: number;
  log: (line: string) => void;
  fetcher?: typeof fetch;
  answer?: (call: Call) => Promise<number>;
  silenceMs?: number;
  /** Delay before listening again: after an ordinary end, or after `failures` in a row. */
  wait?: (failures: number) => number;
};

const pause = (failures: number) => failures === 0 ? Math.random() * 2_000
  : Math.min(LONGEST_WAIT_MS, FIRST_WAIT_MS * 2 ** (failures - 1)) * (0.8 + Math.random() * 0.4);

function sealedCall(line: string): SealedCall | null {
  try {
    const value = JSON.parse(line) as SealedCall;
    return [value.recipient, value.nonce, value.box].every(item => typeof item === "string")
      && Number.isSafeInteger(value.expiresAt) ? value : null;
  } catch { return null; }
}

async function* lines(body: ReadableStream<Uint8Array>, alive: () => void): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  let rest = "";
  const reader = body.getReader();
  for (;;) {
    const { done, value: chunk } = await reader.read();
    if (done) return;
    alive();
    rest += decoder.decode(chunk, { stream: true });
    for (let end = rest.indexOf("\n"); end >= 0; end = rest.indexOf("\n")) {
      if (end > 0) yield rest.slice(0, end);
      rest = rest.slice(end + 1);
    }
    if (rest.length > MAX_LINE) throw new Error("The directory sent an unbounded line");
  }
}

/**
 * Keeps one quiet connection to the address directory, on which a paired device's sealed addresses arrive when
 * it wants to connect from another network. This computer then connects to the device while the device connects
 * here. No message travels on it, and a call from anyone but an approved device is dropped.
 */
export function listenForCalls(config: PeerConfig, options: CallsOptions): () => void {
  if (!config.directoryUrl || config.role !== "machine" || !config.pushAuth) return () => {};
  const url = new URL(config.directoryUrl.replace(/^ws/, "http"));
  url.pathname = "/endpoint/calls";
  url.searchParams.set("room", config.room);
  const request = admittedRoomFetch(config, options.fetcher ?? fetch);
  const stop = new AbortController();
  const answer = options.answer ?? ((call: Call) => dial(call, { listener: options.listener, signal: stop.signal }));
  const silenceMs = options.silenceMs ?? SILENCE_MS;
  let failures = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const receive = (line: string) => {
    const sealed = sealedCall(line);
    const controllers = peerPublicKeys(config.peerPublicKey, config.extraPeerPublicKeys).filter(controllerPeerGate(config));
    const call = sealed && openCall(sealed, config, controllers);
    if (!call) return;
    void answer(call).then(opened => options.log(opened
      ? "a device connected to this computer directly from another network"
      : "a device called from another network, but its router or this one let no connection through"), () => {});
  };

  const listen = async () => {
    const link = new AbortController();
    const abort = () => link.abort();
    stop.signal.addEventListener("abort", abort, { once: true });
    let silence = setTimeout(abort, silenceMs);
    const alive = () => { clearTimeout(silence); silence = setTimeout(abort, silenceMs); };
    try {
      const response = await request(url, { headers: { Authorization: `Bearer ${config.pushAuth}` }, signal: link.signal });
      if (!response.ok || !response.body) { await response.body?.cancel(); throw new Error("The directory has no call line"); }
      failures = 0;
      for await (const line of lines(response.body, alive)) receive(line);
    } catch { failures += 1; } finally {
      clearTimeout(silence);
      stop.signal.removeEventListener("abort", abort);
      link.abort();
    }
    if (stop.signal.aborted) return;
    timer = setTimeout(() => void listen(), (options.wait ?? pause)(failures));
    timer.unref();
  };
  void listen();
  return () => { stop.abort(); clearTimeout(timer); };
}
