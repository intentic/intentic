import type { ModelSource } from "@intentic/sandbox-contract/models/model-pins";
import type { ModelRole, ModelRoleEntry, WornRole } from "@intentic/sandbox-contract/models/model-roles";
import type { SetupSettings } from "@intentic/sandbox-contract/models/model-setups";
import type { ModelPin } from "@intentic/sandbox-contract/schemas/agent";
import { useT } from "@intentic/ui/i18n";
import { computed, type ComputedRef, type InjectionKey, type Ref, ref, shallowRef } from "vue";
import { useModelRoles } from "../../../../models/jobs/useModelRoles";
import { catalogsReading, roleSources, useConnectedCatalogs } from "../../../../models/providers/roleModel";
import { type SandboxSettingsSeam, useSandboxSettings } from "../../../../models/sandbox/useSandboxSettings";
import { type PlacedJob, type SetupsView, type SetupView, setupsView, withJobOn, withJobOnNewSetup } from "../models/modelSetups";
import type { DropTarget } from "../models/useJobDrag";

// Placing a job away from the Jobs page: where an extension's powers are read (AgentRunJobs.vue) and on a role's own page
// (roles/RoleRunsOn.vue). Each choice is written to `roleSetups` under the job's id exactly as that page writes it, so
// wherever it is made there is one placement.

// What placing a job reads and writes outside the Jobs page: the settings it writes `roleSetups` into, the served jobs
// and roles, and the connected models the presets are worked out from. A seam injected with these composables as its
// default, so a suite hands it fakes through provide.
export interface JobPlacementSeam extends SandboxSettingsSeam {
    readonly roles: ComputedRef<readonly ModelRoleEntry[] | undefined>;
    /** The roles as jobs; undefined on a daemon whose role cards hold their own models (useModelRoles.ts). */
    readonly worn: ComputedRef<readonly WornRole[] | undefined>;
    readonly sources: ComputedRef<readonly ModelSource[]>;
    /** Whether `sources` may still gain models, so a preset cannot be worked out from them yet. */
    readonly reading: ComputedRef<boolean>;
    /** Keeps the connected catalogs a preset is worked out from read while the caller is mounted, from when `wanted` says so. */
    readonly followCatalogs: (wanted?: () => boolean) => void;
}

export const JOB_PLACEMENT_KEY: InjectionKey<JobPlacementSeam> = Symbol(`jobPlacement`);

export const useJobPlacement = (): JobPlacementSeam => {
    const { settings, patch, refusal } = useSandboxSettings();
    const { roles, worn } = useModelRoles();
    return { settings, patch, refusal, roles, worn, sources: roleSources, reading: catalogsReading, followCatalogs: useConnectedCatalogs };
};

/** The jobs a view draws, and every job a first placement must write down so the rest stay where they run. */
export interface JobsInView {
    readonly jobs: Readonly<Ref<readonly PlacedJob[]>>;
    readonly known: Readonly<Ref<readonly PlacedJob[]>>;
    readonly worn?: Readonly<Ref<readonly WornRole[]>>;
}

/** Those jobs on their setups, and the Jobs page's panel (ModelJobPanel.vue) opened on one of them to move it. */
export const useJobPanel = (
    { settings, patch, sources, reading, followCatalogs }: Pick<JobPlacementSeam, "settings" | "patch" | "sources" | "reading" | "followCatalogs">,
    { jobs, known, worn }: JobsInView,
) => {
    const t = useT();
    const stored = computed<SetupSettings>(() => ({ modelSetups: settings.value?.modelSetups ?? [], roleSetups: settings.value?.roleSetups }));
    const view = computed<SetupsView>(() => setupsView(stored.value, sources.value, jobs.value, worn?.value, reading.value));
    /** The setup a job is on, or undefined for one on none. */
    const setupOf = (role: ModelRole): SetupView | undefined => view.value.setups.find((setup) => setup.roles.includes(role));

    const open = shallowRef<{ readonly role: ModelRole; readonly anchor: HTMLElement } | undefined>(undefined);
    // The panel names each setup's first model, worked out from the connected catalogs: read once it is first opened.
    const asked = ref(false);
    followCatalogs(() => asked.value);
    const toggle = (role: ModelRole, anchor: HTMLElement): void => {
        asked.value = true;
        open.value = open.value?.anchor === anchor ? undefined : { role, anchor };
    };
    const setOpen = (value: boolean): void => {
        if (!value) {
            open.value = undefined;
        }
    };

    // Onto a setup (or none), or onto a new one that starts as a copy of what the job runs on now: its setup's models, or
    // `own`, a list it holds in place of one. Answers the job moved.
    const move = (target: DropTarget, own?: readonly ModelPin[]): ModelRole | undefined => {
        const role = open.value?.role;
        open.value = undefined;
        if (role === undefined) {
            return undefined;
        }
        patch(
            target.kind === `new`
                ? withJobOnNewSetup(stored.value, known.value, role, (n) => t(`sandbox.agentModels.setupN`, { n }), own ?? setupOf(role)?.pins ?? [])
                : withJobOn(stored.value, known.value, role, target.kind === `unassigned` ? undefined : target.id),
        );
        return role;
    };

    return { view, setupOf, open, toggle, setOpen, move };
};
