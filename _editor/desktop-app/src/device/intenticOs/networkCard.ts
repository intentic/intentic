import type { IntenticOsNetworkStatus, IntenticOsWifiList, IntenticOsWifiNetwork } from "@intentic/sandbox-contract/schemas/intentic-os";
import type { OsWifiJoin } from "../../osSettings";

// THE NETWORK, READ (src-tauri/src/os_settings.rs runs `ic os network`, settings.ts holds it, NetworkCard.vue and the
// bar's network panel draw it, the list of networks through WifiNetworks.vue):
// how this computer is online, the Wi-Fi networks in reach in the order a person looks for theirs, which of them asks for
// a password before joining, and what a join came to. Pure, so each case is tested by value (networkCard.test.ts).

/** How strong a signal is, in the four steps the bars draw. */
export type Strength = 1 | 2 | 3 | 4;

export const strengthOf = (signal: number): Strength => {
    if (signal >= 75) {
        return 4;
    }
    if (signal >= 50) {
        return 3;
    }
    return signal >= 25 ? 2 : 1;
};

/** How this computer is online, as the card's first line says it. A cable's connection is NetworkManager's own name
 *  ("Wired connection 1"), which says nothing a person needs, so it is not repeated. */
export type Online =
    | { readonly kind: `wifi`; readonly name: string | undefined; readonly strength: Strength | undefined }
    | { readonly kind: `wired` }
    | { readonly kind: `offline` };

export const onlineOf = (status: IntenticOsNetworkStatus): Online => {
    if (!status.connected || status.kind === `none`) {
        return { kind: `offline` };
    }
    if (status.kind === `ethernet`) {
        return { kind: `wired` };
    }
    return { kind: `wifi`, name: status.name ?? undefined, strength: status.signal === null ? undefined : strengthOf(status.signal) };
};

/** The words for how this computer is online, as the Network card's line and the network panel's head say it: what it
 *  is (each kind its own message), the Wi-Fi network's name, and its strength as a word. Unread is offline. Pure. */
export interface OnlineSentence {
    kind: Online[`kind`];
    name?: string;
    strength?: StrengthWord;
}

export type StrengthWord = `weak` | `fair` | `good` | `strong`;

export const STRENGTH_WORDS = { 1: `weak`, 2: `fair`, 3: `good`, 4: `strong` } as const satisfies Record<Strength, StrengthWord>;

export const onlineSentenceOf = (status: IntenticOsNetworkStatus | undefined): OnlineSentence => {
    const online = status === undefined ? ({ kind: `offline` } as const) : onlineOf(status);
    if (online.kind !== `wifi`) {
        return { kind: online.kind };
    }
    const sentence: OnlineSentence = { kind: `wifi` };
    if (online.name !== undefined) {
        sentence.name = online.name;
    }
    if (online.strength !== undefined) {
        sentence.strength = STRENGTH_WORDS[online.strength];
    }
    return sentence;
};

// The one in use, then those this computer has joined before, then the rest.
const rankOf = (network: IntenticOsWifiNetwork): number => {
    if (network.active) {
        return 0;
    }
    return network.known ? 1 : 2;
};

/** The networks the card lists: the one in use first, then those joined before, then the rest, each strongest first. A
 *  hidden network broadcasts no name, and cannot be picked by one. */
export const networksShown = (list: IntenticOsWifiList): readonly IntenticOsWifiNetwork[] =>
    list.networks.filter((network) => network.ssid !== ``).sort((one, other) => rankOf(one) - rankOf(other) || other.signal - one.signal);

/** The networks drawn before the first look has answered (it takes the adapter seconds): the one in use, from the quick
 *  status read, so a panel opened on Wi-Fi says at once what it is on. Once the look answers, its list. Pure. */
export const networksDrawn = (
    list: IntenticOsWifiList | undefined,
    status: IntenticOsNetworkStatus | undefined,
): readonly IntenticOsWifiNetwork[] => {
    if (list !== undefined) {
        return networksShown(list);
    }
    if (status === undefined || !status.connected || status.kind !== `wifi` || status.name === null || status.name === ``) {
        return [];
    }
    return [{ ssid: status.name, signal: status.signal ?? 0, secured: false, known: true, active: true }];
};

/** A network that asks for its password before the first join: locked, and not one this computer already knows. A
 *  known one rejoins by itself, and an open one needs none. */
export const asksPassword = (network: IntenticOsWifiNetwork): boolean => network.secured && !network.known && !network.active;

/** What the card says after a join: nothing more to say, the password field (again, after a wrong one), or why not. */
export type JoinSaid =
    | { readonly kind: `joined` }
    | { readonly kind: `ask`; readonly wrong: boolean }
    | { readonly kind: `failed`; readonly reason: string | undefined }
    | { readonly kind: `notOs` };

export const joinSaidOf = (join: OsWifiJoin): JoinSaid => {
    switch (join.outcome) {
        case `joined`:
            return { kind: `joined` };
        case `needsPassword`:
            return { kind: `ask`, wrong: false };
        case `wrongPassword`:
            return { kind: `ask`, wrong: true };
        case `notOs`:
            return { kind: `notOs` };
        default:
            return { kind: `failed`, reason: join.reason ?? undefined };
    }
};
