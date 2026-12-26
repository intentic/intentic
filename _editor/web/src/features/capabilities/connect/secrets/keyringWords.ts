import type { KeyringShareMode, KeyringSource } from "@intentic/sandbox-contract/schemas/keyring";
import type { SandboxKeyring } from "@intentic/sandbox-contract/schemas/secrets";
import { t } from "@intentic/ui/i18n";
import { phoneBrowser } from "../../../../client/endpoint/endpoint";

// The words a secret kept on one of the owner's computers is said in, wherever it is drawn: its row, the need card that
// keeps one there, the keyrings panel. One spelling of each share mode, so the card that chose it and the row that shows
// it cannot drift apart.

/** A share mode as a person says it: when the sandbox gets the value. */
export const keyringModeWords = (mode: KeyringShareMode): string => {
    switch (mode) {
        case `each-use`:
            return t(`capabilities.keyring.modeEachUse`);
        case `while-here`:
            return t(`capabilities.keyring.modeWhileHere`);
        case `copy`:
            return t(`capabilities.keyring.modeCopy`);
    }
};

/** What a share mode means in practice, one sentence, for the moment it is chosen. */
export const keyringModeExplained = (mode: KeyringShareMode, machine: string): string => {
    switch (mode) {
        case `each-use`:
            return t(`capabilities.keyring.modeEachUseExplained`, { machine });
        case `while-here`:
            return t(`capabilities.keyring.modeWhileHereExplained`, { machine });
        case `copy`:
            return t(`capabilities.keyring.modeCopyExplained`, { machine });
    }
};

/** The command that changes a keyring entry, typed on the computer that holds it: nothing here can change it. */
export const keyringEditCommand = (name: string): string => `intentic-machine keyring edit ${name}`;

/**
 * The link that opens Passwords in the Intentic app on the reader's computer, on one entry when named. Passwords is the
 * computer's (the app's "This computer"), never a sandbox's: the sandbox holds pointers and lists them as secrets. The
 * app hears `intentic://passwords[?entry=NAME]` (desktop-app setup_link.rs); a browser without it hands the link to the
 * OS, which opens the app where one is installed.
 */
export const passwordsLink = (name?: string): string => (name === undefined ? `intentic://passwords` : `intentic://passwords?entry=${encodeURIComponent(name)}`);

/**
 * The link that opens Passwords on its Requests, where an agent's ask that nobody answered at the computer waits (a want
 * row's way there). An app from before `view` (2026-12-05) opens Passwords on its list.
 */
export const passwordsRequestsLink = `intentic://passwords?view=requests`;

/** Whether this device can hold the app those links open: a phone cannot, and the press there did nothing at all. */
export const opensPasswords = (userAgent: string = navigator.userAgent): boolean => !phoneBrowser(userAgent);

/** A keyring's standing as a short phrase: offline, locked or unlocked. */
export const keyringStanding = (keyring: Pick<SandboxKeyring, `online` | `locked`>): string => {
    if (!keyring.online) {
        return t(`capabilities.keyring.offline`);
    }
    return keyring.locked === true ? t(`capabilities.keyring.locked`) : t(`capabilities.keyring.unlocked`);
};

// Product names, the same in every language.
const SOURCES = {
    bitwarden: `Bitwarden`,
    "1password": `1Password`,
    keepassxc: `KeePassXC`,
} as const satisfies Readonly<Record<Exclude<KeyringSource, `keyring`>, string>>;

/** Where a keyring entry's value comes from at each use: the password manager it is read from, or the keyring itself. */
export const keyringSourceNote = (source: KeyringSource): string =>
    source === `keyring` ? t(`capabilities.secretDevice.pointerOnly`) : t(`capabilities.secretDevice.readFrom`, { source: SOURCES[source] });
