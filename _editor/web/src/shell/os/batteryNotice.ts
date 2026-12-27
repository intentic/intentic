import { t } from "@intentic/ui/i18n";
import { type Ref, watch } from "vue";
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

export const useBatteryNotice = (status: Readonly<Ref<OsStatus | undefined>>): void => {
    let said: BatteryLevel | undefined;
    watch(
        () => status.value?.power,
        (power) => {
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
