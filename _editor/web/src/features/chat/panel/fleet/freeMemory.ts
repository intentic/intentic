import { errorMessage } from "@intentic/base/errors";
import { type MemoryReclaimResult, reclaimCameTo } from "@intentic/sandbox-contract/schemas/metrics";
import { t } from "@intentic/ui/i18n";
import { ref } from "vue";
import { sandboxRpc } from "../../../../client/sandbox/sandboxRpc";
import { reclaimWords } from "./fleetWords";

// "Free memory" on the composer's strip (POST /system/memory/reclaim, offered by fleetWords.ts offersReclaim): one press
// at a time, its progress, and what came of it in words. The daemon reads the computer until it has what was freed, a few
// seconds, so the strip says at once that it is under way; the answer stays there until the person waves it away or
// presses again.

export type FreeMemoryState =
    | { readonly kind: `idle` }
    | { readonly kind: `running` }
    // `again`: whether another press could come to more, false once this one came to nothing.
    | { readonly kind: `done`; readonly text: string; readonly again: boolean }
    | { readonly kind: `failed`; readonly text: string };

// `pressed` hears each press end, for the figures it changed to be read again. `reclaim` is the daemon's press, swapped in
// a test.
export const useFreeMemory = (pressed: () => void, reclaim: () => Promise<MemoryReclaimResult> = () => sandboxRpc.system.reclaimMemory()) => {
    const state = ref<FreeMemoryState>({ kind: `idle` });
    const press = async (): Promise<void> => {
        if (state.value.kind === `running`) {
            return;
        }
        state.value = { kind: `running` };
        try {
            const result = await reclaim();
            const cameTo = reclaimCameTo(result);
            state.value = { kind: `done`, text: reclaimWords(result), again: cameTo === `gained` || cameTo === `unread` };
        } catch (error) {
            state.value = { kind: `failed`, text: t(`chat.fleetAdvice.freeFailed`, { error: errorMessage(error) }) };
        }
        pressed();
    };
    const clear = (): void => {
        if (state.value.kind !== `running`) {
            state.value = { kind: `idle` };
        }
    };
    return { state, press, clear };
};
