import { join } from 'node:path';
import type { VoiceInboxSettings as DeviceSettings } from '../../../../../packages/protocol/schema';
import { configDir } from '../../config/runtime/paths';
import type { VoiceInboxSettings } from '..';
import { keychainSecretStore, type SecretStore } from '../source/plaud/secrets';
import { keychainKeyStore, openVault, type KeyStore, type Vault } from '../store';

/** This computer's inbox: the encrypted state file and the PLAUD sign-in, both kept only here. */
export type Inbox = { vault: Vault; secrets: SecretStore };

let opened: Inbox | null = null;

/** The state key never changes once made, so a long-running process asks the Keychain for it once. */
function remembered(keys: KeyStore): KeyStore {
  let key: string | null = null;
  return { persistent: keys.persistent, read: () => (key ??= keys.read()), create: () => (key = keys.create()) };
}

/** The inbox the `voice-plaud` command and the monitor share. */
export function localInbox(): Inbox {
  opened ??= { vault: openVault(join(configDir(), 'voice-inbox', 'plaud.json'), remembered(keychainKeyStore('voice-inbox-plaud'))),
    secrets: keychainSecretStore('plaud-default') };
  return opened;
}

/** Routing settings from what the owner's device sent; without them every computer and agent is still to be chosen. */
export function routingSettings(device: DeviceSettings | undefined): VoiceInboxSettings {
  const computers = device?.computers ?? [];
  return {
    speakers: { ownerLabels: device?.ownerLabels ?? [] },
    routing: { aliases: device?.aliases ?? [], available: [...new Set(computers.flatMap(computer => computer.providers))],
      projects: device?.projects ?? [], computers, ...(device?.defaultComputer ? { defaultComputer: device.defaultComputer } : {}) },
    ...(device?.startPhrases ? { startPhrases: device.startPhrases } : {}),
  };
}
