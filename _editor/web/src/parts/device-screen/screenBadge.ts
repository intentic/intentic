import type { Tip, Tone } from "@intentic/ui";
import { t } from "@intentic/ui/i18n";
import type { MediaStats } from "../../models/browsers/media/frameBook";
import type { ScreenStatus } from "./useDeviceScreen";

// THE CONNECTION, IN ONE GLANCE: whether the picture comes straight from the computer (a peer connection) or through
// the sandbox, and the three numbers that say whether it is good, the round trip, frames a second and the bitrate.
// While it is not live, the state instead. Pure, for the badge (ConnectionBadge.vue) and its test.

export interface ScreenBadge {
    readonly tone: Tone;
    readonly label: string;
    // The numbers, once the stream has said them.
    readonly detail: string | undefined;
    readonly tip: Tip;
}

const rate = (kbps: number): string => (kbps >= 1000 ? `${(kbps / 1000).toFixed(1)} Mb/s` : `${Math.round(kbps)} kb/s`);

/** The stream's numbers in reading order: how late, how smooth, how much. */
const statsLine = (stats: MediaStats | undefined): string | undefined => {
    if (stats === undefined) {
        return undefined;
    }
    const parts = [stats.rttMs === undefined ? undefined : `${Math.round(stats.rttMs)} ms`, `${stats.fps} fps`, rate(stats.kbps)];
    return parts.filter((part) => part !== undefined).join(` · `);
};

export interface ScreenCarriage {
    readonly carrier: `socket` | `peer`;
    // The device offers a peer connection at all: one that does not (a phone) was never going to be direct.
    readonly peers: boolean;
}

export const screenBadge = (status: ScreenStatus, { carrier, peers }: ScreenCarriage, stats: MediaStats | undefined): ScreenBadge => {
    if (status.kind === `live`) {
        const direct = carrier === `peer`;
        const detail = statsLine(stats);
        return {
            tone: direct ? `success` : `info`,
            label: direct ? t(`sandbox.deviceScreen.direct`) : t(`sandbox.deviceScreen.relayed`),
            detail,
            tip: {
                title: direct ? t(`sandbox.deviceScreen.directTitle`) : t(`sandbox.deviceScreen.relayedTitle`),
                note: direct ? t(`sandbox.deviceScreen.directNote`) : peers ? t(`sandbox.deviceScreen.relayedNote`) : undefined,
            },
        };
    }
    if (status.kind === `failed`) {
        return { tone: `danger`, label: t(`sandbox.deviceScreen.notConnected`), detail: undefined, tip: { title: t(`sandbox.deviceScreen.notConnected`) } };
    }
    if (status.kind === `waiting`) {
        const label = t(`sandbox.deviceScreen.noScreen`);
        return { tone: `warning`, label, detail: undefined, tip: { title: label, note: status.reason } };
    }
    if (status.kind === `standby`) {
        const label = status.cause === `screen-off` ? t(`sandbox.deviceScreen.screenOff`) : t(`sandbox.deviceScreen.needsApproval`);
        return { tone: status.cause === `screen-off` ? `neutral` : `warning`, label, detail: undefined, tip: { title: label } };
    }
    const label = status.kind === `reconnecting` ? t(`sandbox.deviceScreen.reconnecting`) : t(`sandbox.deviceScreen.connecting`);
    return { tone: `warning`, label, detail: undefined, tip: { title: label } };
};
