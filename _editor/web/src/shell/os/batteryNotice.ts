import { t } from "@intentic/ui/i18n";
import { onScopeDispose, type Ref, ref, watch } from "vue";
import { postDesktopNotice, withdrawDesktopNotice } from "../../app/environments/desktopNotices";
import type { OsStatus } from "./osStatus";

// THE BATTERY RUNNING OUT, said to whoever is at the machine: when it is low, and once more when little is left. After that
// the machine stops itself in order (the system's own power service, at about 3 %), so its sandboxes go on where they were.

type Power = OsStatus["power"];

/** Said once each on the way down. The first is where the bar's sign turns amber too. */
const LEVELS = [15, 7] as const;
export type BatteryLevel = (typeof LEVELS)[number];

/** What a reading is worth saying, after `said`: a level it fell to and nobody heard of, `gone` once it charges again, else
 *  nothing. Pure. */
export const batteryNews = (power: Power, said: BatteryLevel | undefined): BatteryLevel | `gone` | undefined => {
    if (power === null || !power.battery || power.percent === null) {
        return undefined;
    }
    if (power.charging !== false) {
        return said === undefined ? undefined : `gone`;
    }
    const percent = power.percent;
    const reached = LEVELS.findLast((level) => percent <= level);
    return reached === undefined || (said !== undefined && reached >= said) ? undefined : reached;
};

const KEY = `os-battery`;

/** Whether this window is the one that says it: each screen has a bar of its own, and the machine one battery. Nothing until
 *  that is known. The next window takes over from one that is closed. */
const useSpeaks = (): Readonly<Ref<boolean | undefined>> => {
    const locks: LockManager | undefined = navigator.locks;
    const speaks = ref<boolean | undefined>(locks === undefined ? true : undefined);
    const closed = Promise.withResolvers<void>();
    const waits = new AbortController();
    const speak = (): Promise<void> => {
        speaks.value = true;
        return closed.promise;
    };
    void locks
        ?.request(KEY, { ifAvailable: true }, (lock) => (lock === null ? undefined : speak()))
        .then(() => {
            if (speaks.value !== true) {
                speaks.value = false;
                return locks.request(KEY, { signal: waits.signal }, speak);
            }
            return undefined;
        })
        // Put away while it waited, or refused the lock: then the others say it.
        .catch(() => undefined);
    onScopeDispose(() => {
        waits.abort();
        closed.resolve();
    });
    return speaks;
};

export const useBatteryNotice = (status: Readonly<Ref<OsStatus | undefined>>): void => {
    const speaks = useSpeaks();
    // What was said, by whichever window.
    let said: BatteryLevel | undefined;
    watch(
        [() => status.value?.power, speaks] as const,
        ([power, isOurs]) => {
            if (isOurs === undefined) {
                return;
            }
            const news = batteryNews(power ?? null, said);
            if (news === undefined) {
                return;
            }
            if (news === `gone`) {
                said = undefined;
                withdrawDesktopNotice(KEY);
                return;
            }
            said = news;
            if (!isOurs) {
                return;
            }
            postDesktopNotice({
                key: KEY,
                kind: `asks`,
                title: t(`shell.os.batteryLeft`, { percent: Math.round(power?.percent ?? news) }),
                body: news === 7 ? t(`shell.os.batteryStops`) : t(`shell.os.batteryPlugIn`),
                silent: false,
            });
        },
        { immediate: true },
    );
};
