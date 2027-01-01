import { hasInjectionContext, inject, type InjectionKey, type Ref } from "vue";
import { definePreference } from "@intentic/ui/preference";

const STORAGE_KEY = `ui-chat-show-tool-calls`;

// Whether a transcript shows tool calls inline, or folds each run behind one node on the spine (transcript/asides/ChatTurnAsides.vue). An
// account-wide preference, like useFileNesting: it governs how every chat's transcript reads. Switched from a run
// itself (an opened run's "Always show steps", an inline run's fold mark) and from Settings → Appearance. Hidden by default;
// turning it on only stops runs from folding, it doesn't change how a call renders.

const showToolCalls: Ref<boolean> = definePreference<boolean>({
    key: STORAGE_KEY,
    read: (raw) => raw === `on`,
    write: (value) => (value ? `on` : `off`),
});

// A page whose reader has no account to keep the choice for (a published conversation) holds it itself, for the visit:
// every run under it follows that one, and nothing is stored.
export const TOOL_CALLS_SHOWN: InjectionKey<Ref<boolean>> = Symbol.for(`intentic.tool-calls-shown`);

export function useToolCalls() {
    const held = hasInjectionContext() ? inject(TOOL_CALLS_SHOWN, undefined) : undefined;
    // `everywhere`: a switch here changes how every chat reads, rather than the one on screen.
    return { showToolCalls: held ?? showToolCalls, everywhere: held === undefined };
}
