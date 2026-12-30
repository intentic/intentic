import type { SkillDraft, SkillSummary } from "@intentic/sandbox-contract/schemas/settings";
import { allLoaded, useLoaded } from "@intentic/extension-api";
import { useMutation, useQueryClient } from "@tanstack/vue-query";
import { computed } from "vue";
import { rpcQuery } from "../../../client/sandbox/rpcQuery";
import { sandboxRpc } from "../../../client/sandbox/sandboxRpc";
import { queryClient as sharedClient } from "../../../lib/queryPersistence";
import { rpcKey } from "../../../lib/queryKeys";
import { useSandboxQuery } from "../../../client/sandbox/useSandboxQuery";
import { useSandboxSettings } from "../../../models/sandbox/useSandboxSettings";
import { useSkillPress } from "./skillPress";
import { useSkillTest } from "./skillTest";

// What the agent knows: the list is a daemon read, since only the daemon sees all the sources a skill can arrive from.
// Switching a baked tool is a settings write riding useSandboxSettings' optimistic write; switching one of the owner's
// own is its own call, since the settings list has no say over the owner's files. Only the list needs refetching after
// either, since enabled state comes from the daemon's own join.

export function useSkills() {
    const queryClient = useQueryClient();
    const { settings, save: saveSettings, isLoading: settingsLoading, error: settingsError } = useSandboxSettings();

    const { query, loaded: listed } = useSandboxQuery(rpcQuery(`skills.list`));
    // The list and the settings that switch its rows, drawn as one: no row is offered before its switch can be read.
    const switches = useLoaded(() => ({ data: settings.value, error: settingsError.value, fetching: settingsLoading.value, wanted: true }));
    const loaded = computed(() => allLoaded([listed.value, switches.value]));

    const invalidate = (): Promise<void> => queryClient.invalidateQueries({ queryKey: rpcKey(`skills.list`) });

    // Upserts by name; refetches rather than patching a row in place, since the daemon (not the form) decides whether a
    // new skill starts enabled.
    const save = useMutation({
        mutationFn: (draft: SkillDraft) => sandboxRpc.skills.save(draft),
        onSuccess: invalidate,
    });

    const remove = useMutation({
        mutationFn: (name: string) => sandboxRpc.skills.remove({ name }),
        onSuccess: invalidate,
    });

    const skills = computed<SkillSummary[]>(() => query.data.value ?? []);

    // A press on a switch: the list's row moved at once and taken back on a refusal, which is said (skillPress.ts).
    const { setEnabled, refusal } = useSkillPress({
        settings,
        switchOwn: async (input) => {
            await sandboxRpc.skills.switch(input);
        },
        saveSkills: async (named) => {
            await saveSettings.mutateAsync({ skills: named });
        },
        client: sharedClient,
    });

    const { setTested, testRefusal } = useSkillTest({
        settings,
        saveTrials: async (skillTrials) => {
            await saveSettings.mutateAsync({ skillTrials });
        },
        client: sharedClient,
    });

    return {
        skills,
        settings,
        loaded,
        save,
        remove,
        setEnabled,
        refusal,
        setTested,
        testRefusal,
    };
}
