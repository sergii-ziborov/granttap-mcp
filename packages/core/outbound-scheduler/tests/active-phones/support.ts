import { once } from "node:events";
import { WebSocketServer, type WebSocket } from "ws";
import { publicKeyIdentifier } from "../../../ciphertext-recipient";
import { generateKeyPair } from "../../../crypto";
import type { PeerConfig } from "../../../relay-client";
import type { PeerPresence } from "../../audience";

export const HOUR = 3_600_000, DAY = 24 * HOUR;

/** One frame the computer handed to the relay, and the phone it was sealed for (by its recipient key id). */
export type Upload = { bytes: number; recipient: number; to: string; frame: string };

/**
 * Forwards each frame to the sockets of the role it is addressed to, as the relay does, and counts what the
 * computer uploads. Every phone socket hears every machine frame; a phone opens only what was sealed for it.
 * With `heldAfter`, the relay reads nothing past that many machine frames until `open()`, so the rest wait
 * in the computer's own outbound queue (an ingress window of 16).
 */
export async function loopbackRelay(keys: readonly string[], heldAfter?: number) {
  const server = new WebSocketServer({ port: 0 });
  await once(server, "listening");
  const roles = new Map<WebSocket, string>();
  const ids = new Map(keys.map((key, index) => [publicKeyIdentifier(key), index]));
  const uploads: Upload[] = [];
  let open = heldAfter === undefined, fromMachine = 0;
  server.on("connection", (socket) => {
    socket.send(JSON.stringify({ type: "relay.capabilities", recipientRouting: true, retainedState: true,
      retainedStateGroups: true, ...(heldAfter === undefined ? {} : { ingressWindow: 16 }) }));
    socket.on("message", (raw) => {
      const text = raw.toString();
      const frame = JSON.parse(text) as { v?: number; from?: string; to?: string; recipientKeyId?: string };
      if (frame.v !== 1) return;
      roles.set(socket, frame.from!);
      if (frame.from === "machine") {
        fromMachine += 1;
        if (heldAfter !== undefined && (open || fromMachine <= heldAfter)) receipt(socket, fromMachine);
        uploads.push({ bytes: Buffer.byteLength(text), recipient: ids.get(frame.recipientKeyId ?? "") ?? -1, to: frame.to!,
          frame: text });
      }
      for (const [peer, role] of roles) if (peer !== socket && (frame.to === "all" || frame.to === role)) peer.send(text);
    });
  });
  const receipt = (socket: WebSocket, received: number) => socket.send(JSON.stringify({ type: "relay.ingress", received }));
  const port = (server.address() as { port: number }).port;
  return {
    url: `ws://127.0.0.1:${port}`,
    uploads,
    open: () => {
      open = true;
      for (const [socket, role] of roles) if (role === "machine") receipt(socket, fromMachine);
    },
    close: async () => {
      for (const socket of server.clients) socket.terminate();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

/**
 * Modelled on the owner's pairing on 2026-11-30, 17 keys: the first pairing (seen ten hours ago), the phone in
 * use now, fourteen keys left by reinstalls, TestFlight builds and account sign-ins and last heard from two to
 * twelve days ago, and one silent for forty days.
 */
export function ownersPairing(now: number) {
  const machine = generateKeyPair();
  const phones = Array.from({ length: 17 }, () => generateKeyPair());
  const seen = new Map<string, number>([[phones[0]!.publicKey, now - 10 * HOUR], [phones[1]!.publicKey, now - 60_000]]);
  for (let index = 2; index < 16; index++) seen.set(phones[index]!.publicKey, now - (2 + (index % 11)) * DAY);
  seen.set(phones[16]!.publicKey, now - 40 * DAY);
  const config = (relayUrl: string): PeerConfig => ({ relayUrl, room: "owners-room", role: "machine",
    deviceName: "Owner's Mac", senderId: "machine", myPublicKey: machine.publicKey, mySecretKey: machine.secretKey,
    peerPublicKey: phones[0]!.publicKey, extraPeerPublicKeys: phones.slice(1).map((phone) => phone.publicKey) });
  const presence = (): PeerPresence => ({ primary: phones[0]!.publicKey, lastSeenAt: (key) => seen.get(key) ?? null });
  const phoneConfig = (index: number, relayUrl: string): PeerConfig => ({ relayUrl, room: "owners-room", role: "phone",
    deviceName: `Phone ${index}`, senderId: `phone-${index}`, myPublicKey: phones[index]!.publicKey,
    mySecretKey: phones[index]!.secretKey, peerPublicKey: machine.publicKey });
  return { machine, phones, keys: phones.map((phone) => phone.publicKey), config, presence, seen, phoneConfig };
}

export async function settle(check: () => boolean, ms = 5_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!check() && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 5));
}

export const recipients = (uploads: readonly Upload[]) => [...new Set(uploads.map((upload) => upload.recipient))].sort((a, b) => a - b);
