import type { CapabilityFacts, RepoFacts, ViewBadge } from "@intentic/extension-api";
import { page, pagePath } from "@intentic/sandbox-contract/app-routes";
import type { IconName } from "@intentic/ui";
import { computed, type ComputedRef } from "vue";
import type { SandboxScope } from "../../client/sandbox/scope/useSandboxScope";
import { useSandboxQuery } from "../../client/sandbox/useSandboxQuery";
import { type ActiveExtension, activationBadge, detectActivations, railRank } from "../../workbench/views/registry";
import { pinnedOn } from "../rail/railPins";

// THE READER'S OWN APPS, in the middle of Intentic OS's bar (OsPersonal.vue): the apps of the reader's own sandbox, the
// same ones its rail would wear, kept to those they pinned there. Read through that sandbox's scope, so they are there
// whichever sandbox is open. Only an app whose extension this window has loaded can be named: a workspace extension of
// the personal sandbox alone joins the bar once that sandbox has been opened here.

export interface PersonalApp {
    /** The extension's id, what the app's shell link names (`app=`). */
    readonly app: string;
    /** The extension's own page when it has several; left out for its one page. */
    readonly view?: string;
    readonly label: string;
    readonly icon?: IconName;
    readonly monogram?: string;
    /** Its rail key (railMemory.ts `railKey`, the page without frame or sandbox): how the personal sandbox's pins name it. */
    readonly key: string;
    /** What its rail tile would wear: only while that sandbox is the open one, whose extensions this window runs. */
    readonly badge?: ViewBadge;
}

const personalAppOf = ({ extension, activation }: ActiveExtension, badged: boolean): PersonalApp => {
    const view = activation.key === extension.id ? undefined : activation.key;
    let app: PersonalApp = { app: extension.id, label: activation.title, key: `/${pagePath(page.extension(extension.id, view))}` };
    if (view !== undefined) {
        app = { ...app, view };
    }
    if (activation.icon !== undefined) {
        // SAFETY: Activation.icon is an open string in the extension API, trusted to name an app icon, as the rail's tiles
        // take it (sectionTiles.ts); RailIcon falls back to initials for a name it does not know.
        app = { ...app, icon: activation.icon as IconName };
    }
    if (activation.monogram !== undefined) {
        app = { ...app, monogram: activation.monogram };
    }
    const badge = badged ? activationBadge({ extension, activation }) : undefined;
    return badge === undefined ? app : { ...app, badge };
};

/**
 * The bar's own apps out of what the personal sandbox activates: its rail's apps, in the rail's order, and once the reader
 * has pinned any of them on that sandbox's rail, only those. A repository's own panel is no app. `badged` while that
 * sandbox is the open one. Pure but for an extension's own badge.
 */
export const personalAppsOf = (activations: readonly ActiveExtension[], pinned: ReadonlySet<string>, badged = false): PersonalApp[] => {
    const apps = activations
        .filter(({ extension }) => extension.surface === `rail`)
        .toSorted((left, right) => railRank(left.extension.id) - railRank(right.extension.id))
        .map((active) => personalAppOf(active, badged));
    const kept = apps.filter((app) => pinned.has(app.key));
    return kept.length > 0 ? kept : apps;
};

/** The personal sandbox's apps, read in its scope (none while there is no personal sandbox). */
export function usePersonalApps(scope: SandboxScope): ComputedRef<readonly PersonalApp[]> {
    const known = computed(() => scope.id.value !== undefined);
    const { query: panels } = useSandboxQuery({ ...scope.query(`panels.list`), enabled: known }, scope.at);
    const { query: capabilities } = useSandboxQuery({ ...scope.query(`capabilities.list`), enabled: known }, scope.at);
    const pinned = pinnedOn(() => scope.id.value);
    return computed(() => {
        if (!known.value) {
            return [];
        }
        const repos: readonly RepoFacts[] = panels.data.value?.panels ?? [];
        const declared: readonly CapabilityFacts[] = capabilities.data.value?.capabilities ?? [];
        return personalAppsOf(detectActivations(repos, declared), pinned.value, scope.at() === undefined);
    });
}
