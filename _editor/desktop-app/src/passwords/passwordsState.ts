import type { PasswordsPort } from "@intentic/ext-passwords/app";
import { computed, ref } from "vue";
import type { LocalView } from "@intentic/web/local-host";
import { whileSeen } from "./tauriEvents";
import { tauriPasswordsPort } from "./tauriPort";

type ViewBadge = NonNullable<LocalView[`badge`]>[`value`];

// THE PASSWORDS VIEW'S ONE PORT, and what its rail tile says while the reader is elsewhere (host.ts): the requests
// agents are waiting on and the passwords saved since they were last looked at. The page's own reads keep the counts
// current while it is open; elsewhere they are read once a minute while the reader is in the window, every five while it
// is on screen behind another, and not while it is out of sight, since the vault's status is a run of the
// machine agent (about 0.65 s of a core, src-tauri's keyring/pipe.rs).

const fresh = ref(0);
const requests = ref(0);
// This computer's vault as last read: unknown until the first read answers.
const vault = ref<`unknown` | `not-set-up` | `ready` | `unavailable` | `needs-update`>(`unknown`);
let port: PasswordsPort | undefined;
// The status reads running now, and when the last one ended: the rail's tick leaves the keyring alone while the page is
// reading it, since every read is an agent process of its own that asks the keyring, and a busy computer pays for each.
let reading = 0;
let readAt = 0;

/** The port the page mounts the app with: this computer's, its list and requests counted as they are read. */
export const passwordsPort = (): PasswordsPort => {
    if (port === undefined) {
        const inner = tauriPasswordsPort();
        port = {
            ...inner,
            status: async () => {
                reading += 1;
                try {
                    const status = await inner.status();
                    // An existing vault awaiting its separate update keeps its way in on the rail.
                    vault.value = status.kind === `unavailable` && status.fix !== undefined ? `needs-update` : status.kind;
                    return status;
                } finally {
                    reading -= 1;
                    readAt = Date.now();
                }
            },
            list: async () => {
                const items = await inner.list();
                fresh.value = items.filter((item) => item.fresh).length;
                return items;
            },
            requests: async () => {
                const waiting = await inner.requests();
                requests.value = waiting.length;
                return waiting;
            },
        };
    }
    return port;
};

/**
 * Whether Passwords has a tile on the rail (2026-10-19): only once this computer has a vault, or an agent's request waits
 * on one. A new owner meets an agent workspace, not a password manager; until then This device offers the setup.
 */
export const passwordsInRail = computed(() => vault.value === `ready` || vault.value === `needs-update` || requests.value > 0);

/** This device's one-line way in: shown while this computer can have Passwords and has not set it up. */
export const passwordsOffered = computed(() => vault.value === `not-set-up`);

/** Requests are owed an answer, so they are the tile's call; fresh captures only an inventory to look at. */
export const passwordsBadge = computed((): ViewBadge | undefined => {
    if (requests.value > 0) {
        return { count: requests.value + fresh.value, tone: `info` };
    }
    return fresh.value > 0 ? { count: fresh.value, tone: `neutral` } : undefined;
});

const BADGE_MS = 60_000;
const BADGE_AWAY_MS = 5 * 60_000;

const readCounts = async (): Promise<void> => {
    // Being read: the page is open and keeps the counts current itself.
    if (reading > 0) {
        return;
    }
    const own = passwordsPort();
    try {
        const status = await own.status();
        if (status.kind === `ready`) {
            await Promise.all([own.list(), own.requests()]);
        }
    } catch {
        // allow(silent-catch): a tile with nothing to say says nothing; the page itself shows why when opened
    }
};

/** Started once per window by its host: the tile's counts, read again and again while the window is seen. */
export const followPasswords = (): void => {
    whileSeen(readCounts, { near: BADGE_MS, away: BADGE_AWAY_MS, readAt: () => readAt });
};
