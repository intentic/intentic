import { nightQuestionsBy, type NightQuestions } from "@intentic/sandbox-contract/schemas/night-hours";
import { computed, type ComputedRef } from "vue";
import { useGuardrails } from "./useGuardrails";

// WHAT A QUESTION GETS AT NIGHT, as the sandbox answers it (2026-12-19): the guardrails' `agents.nightQuestions` (Comfort
// goes with the agent's pick, Secure saves it for morning), held for morning still where the night hours' own stored
// value says so (contract night-hours.ts `nightQuestionsBy`). Read by every place that shows it: Agent ▸ Finishing's night
// hours, the Agents board's moon, the Agent page's summary. A sandbox older than that use case lists no such answer
// (`guarded` false) and still goes by the stored value alone.

export interface NightQuestionsModel {
    /** The sandbox answers it from the guardrails. */
    readonly guarded: ComputedRef<boolean>;
    /** What a question gets at night; undefined until the settings are read. */
    readonly answer: ComputedRef<NightQuestions | undefined>;
}

export function useNightQuestions(stored: () => NightQuestions | undefined): NightQuestionsModel {
    const guardrails = useGuardrails();
    const guarded = computed(() => guardrails.view.value?.effective.some((entry) => entry.useCase === `agents.nightQuestions`) === true);
    const answer = computed(() => {
        const kept = stored();
        const rule = guarded.value ? guardrails.decide(`agents.nightQuestions`)?.rule : undefined;
        return kept === undefined || rule === undefined ? kept : nightQuestionsBy(rule, kept);
    });
    return { guarded, answer };
}
