import { type NightQuestions, nightQuestionsBy, type WhenAway } from "@intentic/sandbox-contract/schemas/when-away";
import { computed, type ComputedRef } from "vue";
import { type SandboxSettingsSeam, useSandboxSettings } from "../useSandboxSettings";
import { useGuardrails } from "./useGuardrails";

// WHAT A QUESTION GETS WHILE THE OWNER IS AWAY, as the sandbox answers it: the guardrails' `agents.nightQuestions` (Comfort
// goes with the agent's pick, Secure saves it), still held where the settings' own stored value says so (contract
// when-away.ts `nightQuestionsBy`). Read by every place that shows it: Agent ▸ Finishing's group, the Agents board's moon,
// the Agent page's summary, the Guardrails page's exceptions.

export interface WhenAwayModel {
    /** The setting; undefined until it is read, and in a sandbox that keeps none. */
    readonly away: ComputedRef<WhenAway | undefined>;
    /** What a question gets then; undefined with it. */
    readonly questions: ComputedRef<NightQuestions | undefined>;
}

/** `settings` is the sandbox's own unless a group that was handed its settings (SANDBOX_SETTINGS_KEY) passes those on. */
export function useWhenAway({ settings }: Pick<SandboxSettingsSeam, "settings"> = useSandboxSettings()): WhenAwayModel {
    const guardrails = useGuardrails();
    // compat(daemon<1.469.0): such a daemon serves night hours and no whenAway, so what reads this draws nothing.
    const away = computed(() => settings.value?.whenAway as WhenAway | undefined);
    const questions = computed(() => {
        const rule = guardrails.decide(`agents.nightQuestions`)?.rule;
        return away.value === undefined || rule === undefined ? away.value?.questions : nightQuestionsBy(rule, away.value.questions);
    });
    return { away, questions };
}
