import type { PasswordsPort } from "@intentic/ext-passwords/app";
import { computed, ref } from "vue";
import type { LocalView } from "@intentic/web/local-host";
import { pagePresence, type Presence } from "./tauriEvents";
import { tauriPasswordsPort } from "./tauriPort";

type ViewBadge = NonNullable<LocalView[`badge`]>[`value`];

// THE PASSWORDS VIEW'S ONE PORT, and what its rail tile says while the reader is elsewhere (host.ts): the requests
// agents are waiting on and the passwords saved since they were last looked at. The page's own reads keep the counts
// current while it is open; elsewhere they are read once a minute while the reader is in the window, every five while it
// is on screen behind another, and not while it is out of sight (badgeEvery), since the vault's status is a run of the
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

/** How long after the last read the tile's counts are read again: none while nobody can see the window. Pure. */
export const badgeEvery = (shown: boolean, focused: boolean): number | undefined => {
    if (!shown) {
        return undefined;
    }
    return focused ? BADGE_MS : BADGE_AWAY_MS;
};

let stopFollowing: (() => void) | undefined;

/**
 * Started once per window by its host: the counts read as soon as the window is on screen, then again as often as
 * {@link badgeEvery} says, and at once when the reader comes back after longer than that. Answers the stop.
 */
export const followPasswords = (presence: Presence = pagePresence()): (() => void) => {
    if (stopFollowing !== undefined) {
        return stopFollowing;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    // When the tick last went, whether it read or left it to the page.
    let tickAt = 0;
    const read = async (): Promise<void> => {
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
    // The next tick from the later of the last one and the page's own last status read, or none out of sight: called
    // after each tick and whenever the presence moves.
    const schedule = (): void => {
        clearTimeout(timer);
        timer = undefined;
        const every = badgeEvery(presence.onScreen(), presence.focused());
        if (every === undefined) {
            return;
        }
        // allow(product-polling): the keyring pushes nothing about its counts; read only while the window is seen, every minute (five behind another), and at once when the reader comes back
        timer = setTimeout(() => void tick(), Math.max(0, Math.max(tickAt, readAt) + every - Date.now()));
    };
    const tick = async (): Promise<void> => {
        tickAt = Date.now();
        // Being read: the page is open and keeps the counts current itself.
        if (reading === 0) {
            await read();
        }
        schedule();
    };
    const stopPresence = presence.follow(schedule);
    schedule();
    const stop = (): void => {
        clearTimeout(timer);
        stopPresence();
        stopFollowing = undefined;
    };
    stopFollowing = stop;
    return stop;
};
