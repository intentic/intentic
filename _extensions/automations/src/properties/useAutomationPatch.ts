import { AutomationSchema, type AutomationSummary } from "@intentic/sandbox-contract/schemas/automations";
import { type QueryClient, useQueryClient } from "@tanstack/vue-query";
import { computed, inject, type InjectionKey, provide, ref, type Ref } from "vue";
import { automationsAttention, automationsQuery } from "../attention";
import { host } from "../host";
import { t } from "../i18n.js";
import { type AutomationChange, type AutomationWrites, queueAutomationChange, SandboxSwitched } from "./automationWrites";

export type { AutomationChange } from "./automationWrites";

// AN AUTOMATION NOT SAVED YET: its settings are drawn and changed by the same components an opened one uses, and their
// changes go into the draft rather than to the daemon. Provided by the draft row (draft/AutomationDraft.vue).
const DRAFT: InjectionKey<(change: AutomationChange) => void> = Symbol(`automation-draft`);
export const provideDraftWriter = (write: (change: AutomationChange) => void): void => provide(DRAFT, write);
/** Whether what is drawn here is a draft: its panels settle a change ("Done") rather than save one. */
export const useDrafting = (): boolean => inject(DRAFT, undefined) !== undefined;

// The daemon's side of a change (automationWrites.ts): the automation as the daemon's list answers it, less what only
// the list carries (its runs, its next fire, what its check saw, its door's token), which the schema's parse drops; one
// gone from that list is not written back into being from a page that still shows it. After a write, the page's list and
// the tile's badge read again, so switching one back on clears the badge.
const daemonWrites = (queryClient: QueryClient): AutomationWrites => {
    const api = host();
    const list = automationsQuery();
    return {
        read: async (id) => {
            const found = (await api.sandbox.rpc.automations.list()).automations.find((automation) => automation.id === id);
            if (found === undefined) {
                throw new Error(t(`automationRow.couldntSave`));
            }
            return AutomationSchema.parse(found);
        },
        write: async (automation) => {
            await api.sandbox.rpc.automations.upsert(automation);
        },
        written: async () => {
            automationsAttention.refresh();
            await queryClient.invalidateQueries({ queryKey: list.queryKey });
        },
    };
};

// ONE SETTING CHANGED WHERE IT IS SHOWN: the change joins the automation's queue (automationWrites.ts), made in its turn
// to what the daemon holds then, so two settings changed a moment apart both stay. A refusal stays on the setting that
// asked for it, in the daemon's own words, rather than in a banner over the page. Inside a draft, the change is the
// draft's and nothing is sent until it is created.
export const useAutomationPatch = (automation: Ref<AutomationSummary>) => {
    const writes = daemonWrites(useQueryClient());
    const draft = inject(DRAFT, undefined);
    const error = ref<string | undefined>(undefined);
    // This setting's own changes not yet settled, waiting behind another setting's or being written: saving until the
    // last of them is, since one still waiting its turn is no more saved than one on the wire.
    const unsettled = ref(0);
    const saving = computed(() => draft === undefined && unsettled.value > 0);
    const patch = async (change: AutomationChange): Promise<boolean> => {
        error.value = undefined;
        if (draft !== undefined) {
            draft(change);
            return true;
        }
        unsettled.value += 1;
        try {
            await queueAutomationChange(automation.value.id, change, writes);
            return true;
        } catch (err) {
            error.value = err instanceof Error && !(err instanceof SandboxSwitched) ? err.message : t(`automationRow.couldntSave`);
            return false;
        } finally {
            unsettled.value -= 1;
        }
    };
    return { patch, error, saving, drafting: draft !== undefined };
};
