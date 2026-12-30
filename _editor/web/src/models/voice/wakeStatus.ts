import type { IconName } from "@intentic/ui";
import { formatClock, formatList } from "@intentic/ui/format";
import { t } from "@intentic/ui/i18n";
import type { WakeListener } from "./useWakeListener";

// Where listening stands, in the reader's words: one reading for the status bar's chip and the Voice settings, so the
// two never say different things about the same microphone.

/**
 * `active`: someone is talking within earshot; `addressed`: to the agent, by name (or while it waits for a request);
 * `readying`: the microphone is open and the sandbox cannot hear yet.
 */
export type WakeTone = `quiet` | `active` | `addressed` | `readying` | `warning`;

export interface WakeStatus {
    readonly icon: IconName;
    readonly label: string;
    /** The longer sentence: a tooltip, or the line under the switch. */
    readonly detail: string;
    readonly tone: WakeTone;
    /** What a press on the chip does. */
    readonly press: `pause` | `resume` | `settings` | `none`;
}

type Reading = Pick<
    WakeListener,
    `enabled` | `phase` | `mode` | `pausedUntil` | `error` | `names` | `word` | `speaking` | `hearing` | `addressed` | `readiness` | `deafTo` | `micLabel`
>;

/** The names listened for, any of which calls, as a sentence says them: “Teni” or “Max”. */
export const quotedNames = (names: readonly string[]): string =>
    formatList(
        names.map((name) => t(`chat.wake.status.quoted`, { name })),
        `disjunction`,
    );
const anyName = ({ names }: Pick<Reading, `names`>): string => quotedNames(names.value ?? []);
// On the chip, bare.
const nameLabel = ({ names }: Pick<Reading, `names`>): string => formatList(names.value ?? [], `disjunction`);

const failure = (listener: Reading): WakeStatus => {
    const word = anyName(listener);
    switch (listener.error.value) {
        case `mic-blocked`:
            return { icon: `microphone`, label: t(`chat.wake.status.micBlocked`), detail: t(`chat.wake.status.micBlockedDetail`), tone: `warning`, press: `settings` };
        case `no-mic`:
            return { icon: `microphone`, label: t(`chat.wake.status.noMic`), detail: t(`chat.wake.status.noMicDetail`), tone: `warning`, press: `settings` };
        case `needs-rebuild`:
            return { icon: `microphone`, label: t(`chat.wake.status.cannotHear`), detail: t(`chat.wake.status.cannotHearDetail`, { word }), tone: `warning`, press: `settings` };
        case undefined:
            return { icon: `microphone`, label: t(`chat.wake.status.unsupported`), detail: t(`chat.wake.status.unsupportedDetail`), tone: `warning`, press: `settings` };
    }
};

// Listening with a sandbox that cannot hear yet: undefined once it can.
const readying = (listener: Reading): WakeStatus | undefined => {
    const word = anyName(listener);
    const readiness = listener.readiness.value;
    const getting = { icon: `microphone`, tone: `readying`, press: `pause` } as const;
    switch (readiness.state) {
        case `connecting`:
            return { ...getting, label: t(`chat.wake.status.connecting`), detail: t(`chat.wake.status.connectingDetail`, { word }) };
        case `loading`:
            return { ...getting, label: t(`chat.wake.status.loading`), detail: t(`chat.wake.status.loadingDetail`, { word }) };
        case `downloading`: {
            const label =
                readiness.share === undefined
                    ? t(`chat.wake.status.loading`)
                    : t(`chat.wake.status.downloading`, { percent: Math.floor(readiness.share * 100) });
            return { ...getting, label, detail: t(`chat.wake.status.downloadingDetail`, { word }) };
        }
        case `failed`:
            return { icon: `microphone`, label: t(`chat.wake.status.modelFailed`, { word }), detail: t(`chat.wake.status.modelFailedDetail`), tone: `warning`, press: `settings` };
        case `ready`:
            return undefined;
    }
};

export const wakeStatus = (listener: Reading, now: number): WakeStatus | undefined => {
    if (!listener.enabled.value) {
        return undefined;
    }
    if (listener.names.value?.length === 0) {
        return { icon: `microphone`, label: t(`chat.wake.status.nobody`), detail: t(`chat.wake.status.nobodyDetail`), tone: `warning`, press: `settings` };
    }
    const word = anyName(listener);
    const paused = listener.pausedUntil.value;
    if (paused !== undefined && paused > now) {
        const until = formatClock(paused);
        return { icon: `pause`, label: t(`chat.wake.status.paused`, { until }), detail: t(`chat.wake.status.pausedDetail`, { word, until }), tone: `quiet`, press: `resume` };
    }
    switch (listener.phase.value) {
        case `off`:
        case `starting`:
            return { icon: `microphone`, label: t(`chat.wake.status.starting`), detail: t(`chat.wake.status.startingDetail`), tone: `quiet`, press: `none` };
        case `elsewhere`:
            return { icon: `microphone`, label: t(`chat.wake.status.elsewhere`), detail: t(`chat.wake.status.elsewhereDetail`, { word }), tone: `quiet`, press: `none` };
        case `blocked`:
            return { icon: `microphone`, label: t(`chat.wake.status.blocked`), detail: t(`chat.wake.status.blockedDetail`, { word }), tone: `warning`, press: `none` };
        case `failed`:
        case `unsupported`:
            return failure(listener);
        case `listening`: {
            const unready = readying(listener);
            if (unready !== undefined) {
                return unready;
            }
            const deafTo = listener.deafTo.value;
            if (deafTo !== undefined) {
                const why = deafTo === `voice` ? t(`chat.wake.status.speakingDetail`, { word }) : t(`chat.wake.status.dictatingDetail`, { word });
                return { icon: `microphone`, label: nameLabel(listener), detail: why, tone: `quiet`, press: `pause` };
            }
            const addressed = listener.addressed.value !== undefined || listener.mode.value === `called`;
            const busy = listener.speaking.value || listener.hearing.value > 0 || listener.mode.value !== `wake`;
            const label = listener.mode.value === `wake` ? nameLabel(listener) : t(`chat.wake.status.goOn`);
            const mic = listener.micLabel.value;
            const detail = mic === undefined ? t(`chat.wake.status.listeningDetail`, { word }) : t(`chat.wake.status.listeningWithDetail`, { word, mic });
            return { icon: `microphone`, label, detail, tone: addressed ? `addressed` : busy ? `active` : `quiet`, press: `pause` };
        }
    }
};
