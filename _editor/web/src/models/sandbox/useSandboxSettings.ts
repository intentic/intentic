import { sandboxRef, sandboxScopeGuard } from "@intentic/extension-api";
import { sameJson } from "@intentic/sandbox-contract/documents/choices";
import type { ServedSettings } from "@intentic/sandbox-contract/schemas/settings";
import type { NoticeModel } from "@intentic/ui";
import { noticeFrom } from "@intentic/ui/async";
import { t } from "@intentic/ui/i18n";
import { useMutation } from "@tanstack/vue-query";
import { computed, type ComputedRef, type InjectionKey } from "vue";
import { rpcQuery } from "../../client/sandbox/rpcQuery";
import { sandboxRpc } from "../../client/sandbox/sandboxRpc";
import { queryClient } from "../../lib/queryPersistence";
import { rpcKey } from "../../lib/queryKeys";
import { optimisticUpdate, restoreFields } from "../../lib/optimistic";
import { advertisesRoute } from "../../client/sandbox/useDaemonRoutes";
import { useSandboxQuery } from "../../client/sandbox/useSandboxQuery";

// Active sandbox's agent settings (.intentic/config/settings.json), read/written via the daemon's settings routes. All
// per-sandbox agent toggles; `save` sends the fields a control changed and nothing else, so two windows, or a window and
// the sandbox itself, never write over each other's, and the next turn's streamAgent reads them to gate behavior.

const QUERY_KEY = rpcKey(`settings.get`);

type SettingsFields = Partial<ServedSettings>;

const write = (fields: SettingsFields): Promise<{ ok: true }> => {
    // compat(daemon<1.468.0): settings.patch; a daemon that does not name it takes every setting at once, as this window holds them
    if (!advertisesRoute(`settings.patch`)) {
        return sandboxRpc.settings.set({ ...queryClient.getQueryData<ServedSettings>(QUERY_KEY), ...fields });
    }
    return sandboxRpc.settings.patch(fields);
};

// Module-level, not per-caller: the Agent tab is several separately-mounted groups over one settings object, and any of
// them can trigger this. It names one daemon's schema, so a switch clears it.
const dropped = sandboxRef<string | undefined>(() => undefined);

// SAFETY: the keys are read off settings' own fields, so each is one of them.
const fieldsOf = (fields: SettingsFields): (keyof ServedSettings)[] => Object.keys(fields) as (keyof ServedSettings)[];

// Names a field the daemon's POST accepted but didn't keep (an older schema predates it): compares what was sent
// against what a successful write actually stored.
const droppedFieldsReason = (sent: SettingsFields, stored: ServedSettings): string | undefined => {
    const droppedKeys = fieldsOf(sent).filter((field) => !sameJson(stored[field], sent[field]));
    if (droppedKeys.length === 0) {
        return undefined;
    }
    // Same dev-vs-production split as staleDaemonReason.
    const remedy = import.meta.env.DEV
        ? `Your dev image predates it: run 'sh _sandbox/sandbox/scripts/dev-restart.sh'.`
        : t(`sandbox.useSandboxSettings.updateToNewerImage`);
    return t(`sandbox.useSandboxSettings.daemonDidntKeep`, { fields: droppedKeys.join(`, `), remedy });
};

// What a settings group reads and writes, as a seam a group injects with this composable as its default, so its suite hands
// it a fake through provide instead of replacing the daemon client by path.
export interface SandboxSettingsSeam {
    readonly settings: ComputedRef<ServedSettings | undefined>;
    readonly patch: (fields: SettingsFields) => void;
    readonly refusal: ComputedRef<NoticeModel | undefined>;
}
export const SANDBOX_SETTINGS_KEY: InjectionKey<SandboxSettingsSeam> = Symbol(`sandboxSettings`);

export function useSandboxSettings() {
    const { query, error, loaded } = useSandboxQuery(rpcQuery(`settings.get`));

    const save = useMutation(
        {
            // Writes into the cache before the request lands, since every control on the page reads its value and
            // disabled state from this object; otherwise a click shows the old value until the round-trip completes. A
            // refusal takes back the fields this click changed, so a switch never claims a setting the sandbox refused,
            // and a second click still in flight keeps its own.
            mutationFn: (fields: SettingsFields) =>
                optimisticUpdate(QUERY_KEY, (held: ServedSettings) => ({ ...held, ...fields }), () => write(fields), {
                    undo: restoreFields<ServedSettings>(fieldsOf(fields)),
                    client: queryClient,
                }),
            onMutate: () => {
                dropped.value = undefined;
            },
            // Reconciles with what the daemon actually stored either way; a dropped field snaps back silently, so name
            // it once the reconciling read lands (droppedFieldsReason).
            onSettled: async (_data, saveError, fields) => {
                const current = sandboxScopeGuard();
                await queryClient.invalidateQueries({ queryKey: QUERY_KEY });
                const stored = queryClient.getQueryData<ServedSettings>(QUERY_KEY);
                // Read after a switch, `stored` is the next box's settings, which this save never touched.
                if (saveError !== null || stored === undefined || !current()) {
                    return;
                }
                dropped.value = droppedFieldsReason(fields, stored);
            },
        },
        // Same client the reads above use, named rather than injected (see useSandboxQuery).
        queryClient,
    );

    const settings = computed<ServedSettings | undefined>(() => query.data.value);

    // This caller's last save as the daemon refused it, in the daemon's own words, for the group whose control made it.
    // The write is already rolled back on screen (onError above), so without this a switch flicks back and the press
    // reads as nothing at all. Gone once the next save starts, which is when the mutation lets go of its error.
    const refusal = computed<NoticeModel | undefined>(() =>
        save.error.value === null ? undefined : noticeFrom(save.error.value, t(`sandbox.useSandboxSettings.couldntSave`)),
    );

    // These fields and no other. Dropped before the settings are read: a control worked its value out from nothing.
    const patch = (fields: SettingsFields): void => {
        if (settings.value !== undefined) {
            save.mutate(fields);
        }
    };

    return {
        settings,
        patch,
        isLoading: query.isLoading,
        // Every control is disabled until `settings` arrives; render this so a failed read isn't left unexplained.
        error,
        // Where the read stands, for a page that draws values only the answer holds (<Await>): until then, and when it
        // fails, a page drawing schema defaults would show settings the sandbox does not have.
        loaded,
        // Set when the last successful save came back missing a field: the daemon is older than this app.
        dropped,
        refusal,
        save,
    };
}
