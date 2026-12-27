import type { SandboxSummary } from "@intentic/api-contract";
import { type AppsState, type InstalledApp, SANDBOX_PLACE } from "@intentic/sandbox-contract/schemas/native-apps";
import { useQueries } from "@tanstack/vue-query";
import { computed, type ComputedRef, type Ref } from "vue";
import { sandboxScopeOf } from "../../../client/sandbox/scope/sandboxScopeOf";
import { supportsRoute } from "../../../client/sandbox/useDaemonRoutes";
import { useSandbox } from "../../../client/sandbox/useSandbox";
import { sleepOfSandbox } from "../../../client/sandbox/wake/sandboxAnswer";
import { queryClient } from "../../../lib/queryPersistence";
import { here } from "../../../lib/routes/links";
import { copyPage, copySources } from "../../../models/copies/copyFrom";
import { orderedSandboxes } from "../../../models/home/homeFacts";
import { pinnedSandboxes } from "../../../models/home/pinnedSandboxes";
import { sandboxOrder } from "../../../models/home/sandboxOrder";
import { sectionReachable } from "../../../workbench/views/registry";

// THE APPS THE READER HAS IN THEIR OTHER SANDBOXES, offered where one is got here: copied, it comes signed in and set up,
// which no fresh install does (models/copies/copyFrom.ts leads to the page that does it).

export interface AppThere {
    readonly app: InstalledApp;
    readonly from: Pick<SandboxSummary, `id` | `name` | `image`>;
}

// By name where the listings differ: one program comes from more than one source, and each names it its own way.
const isSame = (left: InstalledApp, right: InstalledApp): boolean =>
    (left.listing !== undefined && left.listing === right.listing) || left.name.toLocaleLowerCase() === right.name.toLocaleLowerCase();

/** Each program of `others` this sandbox lacks, once, from the first sandbox that has it. What came with one, which cannot
 *  be taken out of it, is left out: it came with this one too. */
export const appsElsewhere = (state: AppsState, others: readonly { readonly from: AppThere[`from`]; readonly state: AppsState }[]): AppThere[] => {
    const known = state.installed.filter((app) => app.place === SANDBOX_PLACE);
    const found: AppThere[] = [];
    for (const { from, state: there } of others) {
        for (const app of there.installed) {
            if (app.place === SANDBOX_PLACE && app.removable && !known.some((other) => isSame(other, app))) {
                known.push(app);
                found.push({ app, from });
            }
        }
    }
    return found;
};

// Enough to find a program in, and few enough that opening the page asks no more than a rail does.
const MOST_ASKED = 6;
const APPS = `nativeApps.state`;
const STANDS_MS = 60_000;

/** The same, read from the ones that are awake: looking for an app wakes nobody's sandbox. */
export const useAppsElsewhere = (state: Readonly<Ref<AppsState | undefined>>): ComputedRef<readonly AppThere[]> => {
    const { sandboxes, activeSandboxId } = useSandbox();
    const asked = computed(() => {
        if (!supportsRoute(`copies.state`) || !sectionReachable(here(copyPage()))) {
            return [];
        }
        const pinned = pinnedSandboxes.value;
        const rows = orderedSandboxes(copySources(sandboxes.value, activeSandboxId.value), sandboxOrder.value);
        // The pinned ones first: they are the ones in use.
        const inUse = [...rows.filter((row) => pinned.includes(row.id)), ...rows.filter((row) => !pinned.includes(row.id))];
        return inUse.filter((row) => sleepOfSandbox(row) === undefined && sandboxScopeOf(row.id).supportsRoute(APPS)).slice(0, MOST_ASKED);
    });
    const reads = useQueries(
        {
            shallow: true,
            queries: computed(() =>
                asked.value.map(({ id }) => ({ ...sandboxScopeOf(id).query(APPS, undefined, { unpersisted: true }), staleTime: STANDS_MS })),
            ),
        },
        queryClient,
    );
    return computed(() => {
        const mine = state.value;
        return mine === undefined
            ? []
            : appsElsewhere(
                  mine,
                  asked.value.flatMap((from, at) => {
                      const there = reads.value[at]?.data;
                      return there === undefined ? [] : [{ from, state: there }];
                  }),
              );
    });
};

/** Where one is copied from: that sandbox and that app, chosen already. */
export const copyAppLink = ({ app, from }: AppThere): string => here(copyPage({ from: from.id, pick: [`app:${app.name}`] }));
