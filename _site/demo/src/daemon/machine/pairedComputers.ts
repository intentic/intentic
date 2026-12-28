import type { Device } from "@intentic/sandbox-contract/schemas/devices";
import { type DeviceFacts, HOST_NATIVE_ENVIRONMENT, type HostSummary } from "@intentic/sandbox-contract/schemas/hosts";
import { type PeerPairingAnswer, SHORT_CODE_ALPHABET, SHORT_CODE_LENGTH } from "@intentic/sandbox-contract/schemas/short-codes";
import { capabilityList } from "../account/capabilities";
import { pushDomains } from "./machineKit";

// The computers a visitor adds: a pairing minted for a computer's card is redeemed a few seconds later by a computer of
// that kind, which answers from then on as the fleet's own do (fixture/devices.ts). It says its own name when it connects,
// so the Add dialog's last step is reached here as on a real one.

const PAIRING_SECONDS = 600;
// How long after its command is shown it is running over there: a paste, an Enter and a small download.
const CONNECTS_AFTER_MS = 9_000;

const FACTS: Readonly<Record<string, DeviceFacts>> = {
    windows: {
        os: `Windows 11 Pro 24H2`,
        arch: `x64`,
        shell: `PowerShell 7.5`,
        home: `C:\\Users\\ada`,
        roots: [`C:\\Users\\ada`],
        hostname: `STUDIO-PC`,
    },
    // allow(route-literal): a home folder on the computer that connects, not the app's Home.
    linux: { os: `Fedora Linux 43`, arch: `x64`, shell: `/bin/bash`, home: `/home/ada`, roots: [`/home/ada`], hostname: `workbench` },
};

const joined = new Map<string, { readonly platform: string; readonly facts: DeviceFacts; readonly at: number }>();

const code = (): string =>
    Array.from(crypto.getRandomValues(new Uint8Array(SHORT_CODE_LENGTH)), (byte) => SHORT_CODE_ALPHABET[byte % SHORT_CODE_ALPHABET.length]).join(``);

export const pairHost = (id: string): PeerPairingAnswer => {
    setTimeout(() => {
        const card = capabilityList().capabilities.find((each) => each.id === id);
        const platform = String(card?.config[`platform`] ?? ``);
        const facts = FACTS[platform];
        // The add was given up before the computer got there, as a revoked pairing is.
        if (facts !== undefined) {
            joined.set(id, { platform, facts, at: Date.now() });
            pushDomains(`hosts`, `capabilities`);
        }
    }, CONNECTS_AFTER_MS);
    return { token: `pair_${crypto.randomUUID().replaceAll(`-`, ``)}`, code: code(), expiresIn: PAIRING_SECONDS };
};

/** A computer follows its card's new name, as the daemon keeps its connection through one. */
export const relabelHost = (id: string, to: string): void => {
    const held = joined.get(id);
    if (held !== undefined) {
        joined.delete(id);
        joined.set(to, held);
        pushDomains(`hosts`);
    }
};

export const removeHost = (id: string): { ok: true } => {
    joined.delete(id);
    pushDomains(`hosts`);
    return { ok: true };
};

export const joinedHosts = (): HostSummary[] =>
    [...joined].map(([id, { platform, facts, at }]) => ({
        id,
        platform,
        online: true,
        version: `1.474.0`,
        lastSeen: at,
        facts,
        environments: [{ key: HOST_NATIVE_ENVIRONMENT, online: true, version: `1.474.0`, lastSeen: at, facts }],
    }));

export const joinedDevices = (): Device[] =>
    [...joined].map(([id, { platform, facts }]) => ({ key: id, label: facts.hostname ?? id, hostId: id, card: id, platform, online: true, facts }));
