import type { Info } from "@intentic/sandbox-contract/schemas/system";
import { pushDomains } from "./machineKit";

// A NEWER RELEASE WAITING FOR THIS SANDBOX, from `?release=`, sticky per tab like `?outage=` (outage.ts); `?release=none`
// ends it. No mode shows one: every other demo sandbox already runs the newest.
//   offered      out, and nothing downloaded: the machine's own download starts once the page asks for it
//   downloading  the machine 20 s into downloading it, which then ends downloaded
//   staged       downloaded: updating is the restart alone
// With an environment change approved as well (`?mode=full`, then Approve on Sandbox ▸ Environment), both wait for the one
// restart (the contract's one-swap.ts). An update or a rebuild pressed here takes it, as the machine's would.

const STATES = [`offered`, `downloading`, `staged`] as const;
type ReleaseState = (typeof STATES)[number];
const STORAGE_KEY = `intentic.demo.release`;

const INSTALLED = `1.469.2`;
const LATEST = `1.470.0`;
const DOWNLOAD_MS = 45_000;

const resolve = (): ReleaseState | undefined => {
    const url = new URL(window.location.href);
    const asked = url.searchParams.get(`release`);
    if (asked !== null) {
        url.searchParams.delete(`release`);
        window.history.replaceState(window.history.state, ``, url);
        window.sessionStorage.removeItem(STORAGE_KEY);
    }
    const state = STATES.find((candidate) => candidate === (asked ?? window.sessionStorage.getItem(STORAGE_KEY)));
    if (state !== undefined) {
        window.sessionStorage.setItem(STORAGE_KEY, state);
    }
    return state;
};

interface Release {
    state: ReleaseState | undefined;
    // When the download began; meaningful only while downloading.
    readonly startedAt: number;
}
const release: Release = { state: resolve(), startedAt: Date.now() - 20_000 };

const NOTES = [
    `An approved environment change goes in with the next update, in one restart.`,
    `The Files panel opens large folders faster.`,
    `A conversation shows which computer it runs on.`,
];

const downloading = (now: number): Partial<Info> => {
    const share = Math.min(1, (now - release.startedAt) / DOWNLOAD_MS);
    if (share >= 1) {
        release.state = `staged`;
        return staged();
    }
    return { preparing: { channel: `stable`, startedAt: release.startedAt, at: now, phase: `download`, percent: Math.round(share * 100) } };
};
const staged = (): Partial<Info> => ({ staged: { version: LATEST, channel: `stable`, at: release.startedAt } });

/** What /info says of the release on offer; nothing while there is none. */
export const releaseNow = (): Partial<Info> => {
    if (release.state === undefined) {
        return {};
    }
    const now = Date.now();
    return {
        version: INSTALLED,
        latest: LATEST,
        updateAvailable: true,
        channel: `stable`,
        updateNotes: NOTES,
        ...(release.state === `downloading` ? downloading(now) : release.state === `staged` ? staged() : {}),
    };
};

/** Whether a rebuild now would build on the release: the machine has it. */
export const releaseStaged = (): boolean => release.state === `staged`;

/** The sandbox moved onto the release: nothing is on offer any more. */
export const releaseLanded = (): void => {
    if (release.state !== undefined) {
        release.state = undefined;
        window.sessionStorage.removeItem(STORAGE_KEY);
        pushDomains(`update`);
    }
};
