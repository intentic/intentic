import { type StaleAnswer, timeAgo } from "@intentic/ui";
import { useNow } from "@intentic/ui/async";
import { t } from "@intentic/ui/i18n";
import { computed, ref, shallowReactive, watch } from "vue";
import { useSandbox } from "../../client/sandbox/useSandbox";
import { hold } from "./notifications";

// WHAT IS ON SCREEN IS OLD: one card of the lane for every pane on screen (PaneFreshness.vue), saying how old and whether
// a newer answer is still on its way or could not be had. While the sandbox itself is silent it says nothing: that is the
// outage card's to say (shell/notifications/sandboxOutage.ts), with its own clock.

// A sandbox back from a silence is asked for everything again, and until it has answered every read still carries the
// failure the silence gave it: not news, so nothing is said for the first moments.
const SETTLES_AFTER_MS = 3_000;

const panes = shallowReactive(new Set<() => StaleAnswer | undefined>());

/** Counts a pane's answers in for as long as it is mounted; returns what takes it out. */
export const reportStaleAnswer = (read: () => StaleAnswer | undefined): (() => void) => {
    panes.add(read);
    return (): void => {
        panes.delete(read);
    };
};

// One that failed before one still on its way, then the oldest.
const worst = computed((): StaleAnswer | undefined => {
    const stale = [...panes].map((read) => read()).filter((answer) => answer !== undefined);
    const failed = stale.filter((answer) => answer.error !== undefined);
    return (failed.length > 0 ? failed : stale).toSorted((a, b) => a.asOf - b.asOf)[0];
});

export const holdStaleAnswer = (): void => {
    const { reachable } = useSandbox();
    const settled = ref(false);
    let settling: ReturnType<typeof setTimeout> | undefined;
    watch(
        reachable,
        (answering) => {
            clearTimeout(settling);
            settled.value = false;
            if (answering) {
                settling = setTimeout(() => (settled.value = true), SETTLES_AFTER_MS);
            }
        },
        { immediate: true, flush: `sync` },
    );
    const shown = computed(() => (settled.value ? worst.value : undefined));
    const now = useNow(() => shown.value !== undefined, 60_000);
    // By the moment the answer is of, so a retry that fails again does not bring back a card put away.
    const dismissed = ref<number>();
    hold(`stale-answer`, () => {
        const answer = shown.value;
        if (answer === undefined || answer.asOf === dismissed.value) {
            return undefined;
        }
        const card = {
            kind: `condition`,
            title: t(`ui.freshness.updated`, { ago: timeAgo(answer.asOf, { now: now.value }) }),
            dismiss: () => (dismissed.value = answer.asOf),
        } as const;
        return answer.error === undefined
            ? { ...card, tone: `info`, icon: `spinner`, spin: true, detail: t(`ui.freshness.checking`) }
            : { ...card, tone: `warning`, detail: t(`ui.freshness.failed`, { error: answer.error }) };
    });
};
