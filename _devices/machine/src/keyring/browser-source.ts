import type { BrowserStatus } from "@intentic/keyring";
import type { SourceState } from "./app-commands.js";
import type { NativeHostState } from "./native-host-install.js";

// THE BROWSER AS A PLACE PASSWORDS REMEMBERS FROM, said truthfully: a native host registered for a browser only lets
// the extension reach Passwords, and says nothing of whether it saves anything. What does is the extension's own word,
// which each browser's native host keeps in `~/.intentic/keyring/browsers.json` (keyring's native-host/browser-status.ts)
// whenever the extension starts or its saving changes. So the source is ready once some browser says it is capturing,
// and each browser heard from is listed with how it stands; one never heard from is not listed. Pure.

export type BrowserRow = NonNullable<SourceState["browsers"]>[number];

export interface BrowserSourceFacts {
    // The vault's `remember.browser` switch.
    readonly on: boolean;
    // Whether this computer's desktop can have the extension reach Passwords at all (Windows, Linux).
    readonly desktop: boolean;
    readonly hosts: NativeHostState;
    readonly statuses: readonly BrowserStatus[];
}

const rowOf = (status: BrowserStatus): BrowserRow =>
    status.version === undefined
        ? { name: status.name, extension: status.extension, seenAt: status.seenAt }
        : { name: status.name, extension: status.extension, version: status.version, seenAt: status.seenAt };

type Built = { -readonly [K in keyof SourceState]: SourceState[K] };

export const browserSource = (facts: BrowserSourceFacts): SourceState => {
    const browsers = facts.statuses.map(rowOf);
    // Intentic Browser reaches Passwords by itself, with no native host registered for it, so its word is all there is.
    const state: Built =
        facts.hosts.browsers.length === 0 && browsers.length === 0
            ? { source: "browser", on: facts.on, ready: false, available: false, why: "No Chrome, Chromium, Brave or Edge has been run here." }
            : { source: "browser", on: facts.on, ready: browsers.some((row) => row.extension === "capturing"), available: facts.desktop, detail: (facts.hosts.browsers.length > 0 ? facts.hosts.browsers : browsers.map((row) => row.name)).join(", ") };
    // `setup-source browser` writes the host's manifest for every browser found: worth offering only while one lacks it.
    if (facts.hosts.browsers.length > 0 && facts.hosts.ready.length < facts.hosts.browsers.length) {
        state.asks = "Lets the Intentic extension reach Passwords in each browser found.";
    }
    if (browsers.length > 0) {
        state.browsers = browsers;
    }
    return state;
};
