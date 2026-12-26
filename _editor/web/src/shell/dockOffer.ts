import { type InstalledApp, SANDBOX_PLACE } from "@intentic/sandbox-contract/schemas/native-apps";
import { sectionIcon } from "@intentic/ui/icons";
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRouter } from "vue-router";
import type { DockApp, DockView } from "../app/environments/localHost/dockHost";
import { offerToDock, onDocked, onDockOpen, screenHasDock } from "../app/environments/presence/intenticDock";
import { activeSandboxId } from "../app/storage/activeSandbox";
import { seenOnThisComputer } from "../client/endpoint/onThisComputer";
import { useSandbox } from "../client/sandbox/useSandbox";
import { opensFor } from "../features/run/apps/nativeApps";
import { drawnMark } from "../features/run/apps/pinnedApps";
import { useAppPresses, useNativeApps } from "../features/run/apps/useNativeApps";
import { type RailTile, railKey, rememberedTiles } from "./rail/railMemory";

// WHAT A SANDBOX HAS FOR INTENTIC OS'S DOCK (2026-12-26): the tiles its rail keeps, and the apps on it. The tiles are said of
// every sandbox whose rail this browser remembers, in the dock or not, so one put there is whole at once; the apps only of
// the one this page is on and only while it is in the dock, since they are read from the sandbox.

/** The tiles a rail keeps as the dock's views, each page once. Pure. */
export const offeredViewsOf = (tiles: readonly RailTile[]): DockView[] => {
    const views = new Map<string, DockView>();
    for (const tile of tiles) {
        const page = railKey(tile.to).replace(/^\/+/u, ``);
        const icon = sectionIcon(tile.id, tile.icon);
        if (page !== `` && !views.has(page)) {
            views.set(page, { page, label: tile.label, ...(icon === undefined ? {} : { icon }) });
        }
    }
    return [...views.values()];
};

/** Where an app of the sandbox's opens for a reader at its computer, or at another. Pure. */
export const dockOpensOf = (app: InstalledApp, atItsComputer: boolean): DockApp[`opens`] => {
    const at = opensFor(app, atItsComputer);
    if (at === `screen`) {
        return `screen`;
    }
    return app.opens === at ? `tab` : `desktop`;
};

const dockAppOf = async (app: InstalledApp, atItsComputer: boolean): Promise<DockApp> => {
    const { color, image } = await drawnMark(app.mark);
    return {
        key: app.key,
        name: app.name,
        color,
        running: app.running,
        opens: dockOpensOf(app, atItsComputer),
        ...(image === undefined ? {} : { image }),
    };
};

/** Says it while the shell is up; nothing on a screen without a dock. */
export const useDockOffer = (): void => {
    if (!screenHasDock()) {
        return;
    }
    const { sandboxes } = useSandbox();
    const docked = ref<ReadonlySet<string>>(new Set());
    const isDocked = computed(() => activeSandboxId.value !== undefined && docked.value.has(activeSandboxId.value));
    const { state } = useNativeApps(isDocked);
    const presses = useAppPresses(useRouter());

    const said = new Map<string, string>();
    const sayViews = (): void => {
        for (const { id } of sandboxes.value) {
            const views = offeredViewsOf(rememberedTiles(id));
            const words = JSON.stringify(views);
            // Said of this page's own whatever they are: the answer is which sandboxes are in the dock.
            if ((views.length > 0 || id === activeSandboxId.value) && said.get(id) !== words) {
                said.set(id, words);
                offerToDock(id, views.length > 0 ? { views } : {});
            }
        }
    };

    const installed = computed(() => state.value?.installed.filter((app) => app.place === SANDBOX_PLACE));
    let asked = 0;
    const sayApps = async (): Promise<void> => {
        asked += 1;
        const own = asked;
        const id = activeSandboxId.value;
        if (id === undefined || installed.value === undefined || !isDocked.value) {
            return;
        }
        const atItsComputer = seenOnThisComputer(id);
        const apps = await Promise.all(installed.value.map((app) => dockAppOf(app, atItsComputer)));
        // Read again meanwhile, or another sandbox's by now.
        if (own === asked) {
            offerToDock(id, { apps });
        }
    };

    let stops: readonly (() => void)[] = [];
    onMounted(() => {
        stops = [
            onDocked((ids) => (docked.value = new Set(ids))),
            onDockOpen((key) => {
                const app = installed.value?.find((candidate) => candidate.key === key);
                if (app !== undefined) {
                    presses.open(app);
                }
            }),
        ];
        watch([() => sandboxes.value.map(({ id }) => [id, rememberedTiles(id)] as const), activeSandboxId], sayViews, { immediate: true });
        watch([() => JSON.stringify(installed.value), activeSandboxId, isDocked], () => void sayApps(), { immediate: true });
    });
    onBeforeUnmount(() => stops.forEach((stop) => stop()));
};
