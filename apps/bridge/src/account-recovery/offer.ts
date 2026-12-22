import { existsSync } from "node:fs";
import { generateKeyPair, randomId, seal, type KeyPair } from "../../../../packages/core/crypto";
import { createPairing, DEFAULT_RELAY_URL, machineConfigPath, phonePairingPath,
  saveConfig } from "../config";
import { applyNetworkRoute } from "../device-network/settings";
import { readNetworkSettings } from "../device-network/settings";
import { parkedPairingHalves } from "../pairing";
import { controllerPeerGate, prunePendingControllers } from "../pairing/controllers";
import { recordControllerAdded } from "../pairing/presence";
import { admitPhoneKey, evictionFor } from "../paired-phones";

export type RecoveryRequest = { id: string; phonePublicKey: string; expiresAt: number };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const KEY = /^[A-Za-z0-9_-]{43}$/;

/** This computer has a pairing on disk but not the parked phone half an account sign-in builds on. */
export class PairingIncomplete extends Error {
  constructor() {
    super("Existing pairing is incomplete; repair it before account recovery.");
  }
}

/** Well formed, sealed to a 32-byte phone key, and still open: a request this computer can answer at all. */
export function answerableRequest(request: RecoveryRequest, machineId: string, now = Date.now()): boolean {
  return UUID.test(request.id) && UUID.test(machineId) && KEY.test(request.phonePublicKey)
    && Buffer.from(request.phonePublicKey, "base64url").length === 32
    && request.expiresAt > now && request.expiresAt <= now + 5 * 60_000;
}

/** The account server sees this envelope but has no key that can open it. */
export function sealForPhone(payload: unknown, phonePublicKey: string, sender: KeyPair = generateKeyPair()): string {
  const recipient = Buffer.from(phonePublicKey, "base64url").toString("base64");
  const box = seal(payload, recipient, sender.secretKey);
  return JSON.stringify({ senderPublicKey: sender.publicKey, ...box });
}

export function createRecoveryOffer(request: RecoveryRequest, machineId: string): string {
  return prepareRecoveryOffer(request, machineId).sealed;
}

export function prepareRecoveryOffer(request: RecoveryRequest, machineId: string): { sealed: string; pairingChanged: boolean } {
  if (!answerableRequest(request, machineId)) throw new Error("Invalid or expired account recovery request.");
  const existing = parkedPairingHalves();
  if (!existing && (existsSync(machineConfigPath()) || existsSync(phonePairingPath()))) {
    throw new PairingIncomplete();
  }
  if (existing) {
    const recipient = Buffer.from(request.phonePublicKey, "base64url").toString("base64");
    const { machineCfg } = existing;
    if (controllerPeerGate(machineCfg)(recipient)) {
      const { relayUrl, room, myPublicKey: peerPublicKey, pushAuth, directoryUrl } = applyNetworkRoute(machineCfg);
      const refresh = { relayUrl, room, peerPublicKey, pushAuth, directoryUrl };
      const payload = { schema: "granttap.account-refresh.v1", requestId: request.id, machineId, refresh };
      const sender = { publicKey: machineCfg.myPublicKey, secretKey: machineCfg.mySecretKey };
      return { sealed: sealForPhone(payload, request.phonePublicKey, sender), pairingChanged: false };
    }
  }
  const network = readNetworkSettings();
  // A computer serving its own endpoint keeps GrantTap's directory as its pairing base; routing adds the rest.
  const relayUrl = network.mode === "managed" || network.mode === "directLocal" ? DEFAULT_RELAY_URL : network.endpoint;
  let { machineCfg, phoneCfg } = existing ?? createPairing(relayUrl);
  if (existing) {
    machineCfg = prunePendingControllers(machineCfg);
    evictionFor(machineCfg);
    const keys = generateKeyPair();
    phoneCfg = { ...phoneCfg, peerPublicKey: machineCfg.myPublicKey,
      senderId: randomId(8), myPublicKey: keys.publicKey,
      mySecretKey: keys.secretKey };
  }
  const routedPhone = applyNetworkRoute(phoneCfg);
  const payload = { schema: "granttap.account-offer.v1", requestId: request.id,
    machineId, pairing: routedPhone };
  const offer = sealForPhone(payload, request.phonePublicKey);
  // Persist authorization before the server can deliver the phone half.
  if (!existing) {
    saveConfig(machineConfigPath(), machineCfg);
    saveConfig(phonePairingPath(), phoneCfg);
    recordControllerAdded(phoneCfg.myPublicKey);
  } else {
    admitPhoneKey(machineCfg.room, phoneCfg.myPublicKey, request.expiresAt);
  }
  return { sealed: offer, pairingChanged: true };
}
