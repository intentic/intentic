import type { CapabilityCatalogEntry, CapabilityEffect } from "@intentic/capability-catalog";
import type { CapabilitySummary } from "@intentic/sandbox-contract/schemas/capabilities";
import { computed, type Ref, ref, watch } from "vue";
import type { ConnectRun } from "../../../models/capabilities/connect/connectRun";
import type { useCapabilitySubmit } from "../capabilitySubmit";

// The open tile's new row, and what is read beside it. The row stands from the press of Add until its connection's own
// row takes over: with its form while that is open, and as the steps alone when the page was opened again mid-way or
// another row is being read meanwhile.

export interface DraftHost {
    readonly selected: Readonly<Ref<CapabilityCatalogEntry | undefined>>;
    readonly editing: Readonly<Ref<CapabilitySummary | undefined>>;
    readonly adding: Readonly<Ref<boolean>>;
    readonly instances: Readonly<Ref<readonly CapabilitySummary[]>>;
    // The adds running, by the tile each is on, wherever they were pressed.
    readonly making: Readonly<Ref<ReadonlyMap<string, ConnectRun>>>;
    readonly saving: Pick<ReturnType<typeof useCapabilitySubmit>, `run` | `unseen`>;
    // The name the open form would save under.
    readonly savedName: Readonly<Ref<string>>;
    readonly effects: Readonly<Ref<readonly CapabilityEffect[]>>;
    // The tile's last connection, just taken away here.
    readonly gone: Readonly<Ref<string | undefined>>;
}

export const useTileDraft = ({ selected, editing, adding, instances, making, saving, savedName, effects, gone }: DraftHost) => {
    const singleton = computed(() => selected.value?.singleton === true);
    const makingHere = computed(() => (selected.value === undefined ? undefined : making.value.get(selected.value.id)));
    const draftOpen = computed(() => !singleton.value && (adding.value || makingHere.value !== undefined));
    const draftForm = computed(() => adding.value && !saving.unseen.value);
    const removedHere = computed(() => (draftOpen.value || instances.value.length > 0 ? undefined : gone.value));
    // A new connection's form is drawn, and says itself what connecting adds to the sandbox, over its own press.
    const newForm = computed(() => editing.value === undefined && (singleton.value || (draftOpen.value && draftForm.value)));
    const contextEffects = computed(() => (newForm.value ? [] : effects.value));
    // What the tile does and how to get its credential: beside an open form on a wide pane, else folded under the list.
    const contextOpen = ref(false);
    watch(
        () => selected.value?.id,
        () => {
            contextOpen.value = false;
        },
    );
    return {
        draftOpen,
        draftName: computed(() => makingHere.value?.id ?? savedName.value),
        // The new row's add, where its steps are drawn in place of its form.
        draftRun: computed(() => (draftForm.value ? undefined : makingHere.value)),
        connecting: computed(() => makingHere.value !== undefined),
        // A save over the open form that it did not press.
        unseenRun: computed(() => (saving.unseen.value ? saving.run.value : undefined)),
        // The last connection of the open tile, once it is gone and until another is being made.
        removedHere,
        // Add starts another; a new row already open, or the note that offers connecting again, has the one press there is.
        offersAdd: computed(() => !draftOpen.value && removedHere.value === undefined),
        formOpen: computed(() => draftOpen.value || editing.value !== undefined || singleton.value),
        // A connection is being made here, the one time what it needs and what it adds is news.
        addingHere: computed(() => editing.value === undefined && (draftOpen.value || singleton.value)),
        contextOpen,
        // Read whole under the form of a first connection, the one time all of it is news.
        contextWhole: computed(() => newForm.value && instances.value.length === 0),
        contextEffects,
        hasContext: computed(() => selected.value?.guide !== undefined || selected.value?.hint !== undefined || contextEffects.value.length > 0),
    };
};
