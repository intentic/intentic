import type { IntenticOsTelemetry, IntenticOsUsage } from "@intentic/sandbox-contract/schemas/intentic-os-usage";
import { t } from "@intentic/ui/i18n";
import { computed, ref, shallowRef, type ShallowRef } from "vue";
import { osTelemetryCapture, osTelemetrySet, osTelemetryShow } from "../../../osSettings";
import { absent, readInto } from "../reading";
import { agreed } from "../system";

// WHAT USES THIS COMPUTER (src-tauri/src/os_settings/usage.rs runs `ic os telemetry`), as System settings' Usage section
// shows it (../../../systemSettings/usage/): the last hour, day or two weeks, each one answer in the steps of its chart. An
// answer is read again once it could say something new, so coming back to the window costs nothing: the longer the time it
// covers, the more there is to add up for it and the less a minute changes.

export const SPANS = {
    hour: { ms: 3_600_000, steps: 30, freshMs: 9_000 },
    day: { ms: 86_400_000, steps: 48, freshMs: 60_000 },
    weeks: { ms: 14 * 86_400_000, steps: 56, freshMs: 600_000 },
} as const satisfies Readonly<Record<string, { readonly ms: number; readonly steps: number; readonly freshMs: number }>>;
export type Span = keyof typeof SPANS;

export const span = ref<Span>(`hour`);
const answers: Readonly<Record<Span, ShallowRef<IntenticOsUsage | undefined>>> = {
    hour: shallowRef(),
    day: shallowRef(),
    weeks: shallowRef(),
};
/** What ic last said of the time shown. */
export const usage = computed(() => answers[span.value].value);
/** The last hour, which the index says how it stands by, whatever time is shown. */
export const lastHour = computed(() => answers.hour.value);
export const usageError = ref<string | undefined>(undefined);

const readAt = new Map<Span, number>();
const reading = new Map<Span, Promise<void>>();

const read = async (of: Span): Promise<void> => {
    const { ms, steps } = SPANS[of];
    const into = answers[of];
    const before = into.value;
    await readInto(
        `usage`,
        async () => {
            const answer = await osTelemetryShow(Date.now() - ms, steps);
            // A system that had figures a moment ago still keeps them: its base is starting again, say.
            if (answer === null && Object.values(answers).some((each) => each.value !== undefined)) {
                throw new Error(`the figures could not be read just now`);
            }
            return answer;
        },
        into,
        usageError,
    );
    if (into.value !== before) {
        usageError.value = undefined;
        readAt.set(of, Date.now());
    }
};

/** Read the time shown, unless what is on screen is as new as it gets; `anew` does after a change. */
export const loadUsage = async (anew = false): Promise<void> => {
    const of = span.value;
    if (!anew && (absent.has(`usage`) || Date.now() - (readAt.get(of) ?? 0) < SPANS[of].freshMs)) {
        return;
    }
    const under = reading.get(of);
    if (under !== undefined && !anew) {
        return under;
    }
    const mine = read(of).finally(() => {
        if (reading.get(of) === mine) {
            reading.delete(of);
        }
    });
    reading.set(of, mine);
    return mine;
};

/* WHERE THE FIGURES MAY GO. */

/** The answer being changed to. */
export const telemetryChanging = ref<IntenticOsTelemetry | undefined>(undefined);
export const telemetryError = ref<string | undefined>(undefined);

/** `off` deletes what was kept, so that alone is asked about first. */
export const setTelemetry = async (to: IntenticOsTelemetry): Promise<void> => {
    if (telemetryChanging.value !== undefined || usage.value?.telemetry === to) {
        return;
    }
    if (
        to === `off` &&
        !(await agreed({
            title: t(`desktop.os.usage.record.offTitle`),
            body: t(`desktop.os.usage.record.offBody`),
            ok: t(`desktop.os.usage.record.offYes`),
            destructive: true,
        }))
    ) {
        return;
    }
    telemetryChanging.value = to;
    telemetryError.value = undefined;
    try {
        await osTelemetrySet(to);
    } catch (error) {
        telemetryError.value = String(error);
    }
    await loadUsage(true);
    // The other times shown say what was true before it.
    for (const other of Object.keys(answers)) {
        // SAFETY: the keys of a record of every span.
        if (other !== span.value) {
            answers[other as Span].value = undefined;
            readAt.delete(other as Span);
        }
    }
    telemetryChanging.value = undefined;
};

/* THE CLOSER LOOKS the system took by itself. */

export interface Look {
    readonly text?: string;
    readonly error?: string;
}
/** Those opened, by when they were taken: one never changes, so it is read once. */
export const looks = ref(new Map<number, Look>());

export const readLook = async (at: number): Promise<void> => {
    if (looks.value.get(at)?.text !== undefined) {
        return;
    }
    looks.value.set(at, {});
    try {
        looks.value.set(at, { text: (await osTelemetryCapture(at)).trimEnd() });
    } catch (error) {
        looks.value.set(at, { error: String(error) });
    }
};
