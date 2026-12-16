import { AutomationSchema, type AutomationSummary } from "@intentic/sandbox-contract/schemas/automations";
import type { AutomationWrite } from "@intentic/sandbox-contract/schemas/automation-revisions";
import type { Saved } from "@intentic/sandbox-contract/schemas/revisions";
import { type QueryClient, useQueryClient } from "@tanstack/vue-query";
import { computed, inject, type InjectionKey, provide, ref, type Ref } from "vue";
import { automationsAttention, automationsQuery } from "../attention";
import { host } from "../host";
import { t } from "../i18n.js";
import { type AutomationChange, type AutomationWrites, queueAutomationChange, SandboxSwitched, type StoredAutomation } from "./automationWrites";

export type { AutomationChange } from "./automationWrites";

// AN AUTOMATION NOT SAVED YET: its settings are drawn and changed by the same components an opened one uses, and their
// changes go into the draft rather than to the daemon. Provided by the draft row (draft/AutomationDraft.vue).
const DRAFT: InjectionKey<(change: AutomationChange) => void> = Symbol(`automation-draft`);
export const provideDraftWriter = (write: (change: AutomationChange) => void): void => provide(DRAFT, write);
/** Whether what is drawn here is a draft: its panels settle a change ("Done") rather than save one. */
export const useDrafting = (): boolean => inject(DRAFT, undefined) !== undefined;

// The daemon's side of a change (automationWrites.ts): the automation as the daemon's list answers it, at the revision
// it is listed at, less what only the list carries (its runs, its next fire, what its check saw, its door's token), which
// the schema's parse drops; one gone from that list is not written back into being from a page that still shows it. A
// write names the revision of the copy it was made from. After a write, the page's list and the tile's badge read again,
// so switching one back on clears the badge.
const daemonWrites = (queryClient: QueryClient): AutomationWrites => {
    const api = host();
    const list = automationsQuery();
    const storedOf = (found: AutomationSummary): StoredAutomation => ({ automation: AutomationSchema.parse(found), revision: found.revision });
    return {
        listed: (id) => {
            const found = queryClient.getQueryData<{ readonly automations: readonly AutomationSummary[] }>(list.queryKey)?.automations.find((automation) => automation.id === id);
            return found === undefined ? undefined : storedOf(found);
        },
        read: async (id) => {
            const found = (await api.sandbox.rpc.automations.list()).automations.find((automation) => automation.id === id);
            if (found === undefined) {
                throw new Error(t(`automationRow.couldntSave`));
            }
            return storedOf(found);
        },
        write: async (automation, revision) => {
            const sent: AutomationWrite = revision === undefined ? automation : { ...automation, revision };
            const saved: Saved = await api.sandbox.rpc.automations.upsert(sent);
            return saved.revision;
        },
        written: async () => {
            automationsAttention.refresh();
            await queryClient.invalidateQueries({ queryKey: list.queryKey });
        },
    };
};

/** Makes a change to a saved automation in its turn among its settings' changes: for a form that edits the whole of it. */
export const useAutomationWrites = (): ((id: string, change: AutomationChange) => Promise<void>) => {
    const writes = daemonWrites(useQueryClient());
    return (id, change) => queueAutomationChange(id, change, writes);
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
