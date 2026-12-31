import { t } from "@intentic/ui/i18n";
import { computed, type ComputedRef, type Ref } from "vue";
import { useRoute } from "vue-router";
import { here, linkOf, page, pageCovers, type PageLink } from "../../../lib/routes/links";
import { useTier } from "../../../client/sandbox/useTier";
import { useSandbox } from "../../../client/sandbox/useSandbox";
import { areaReachable } from "../../../client/sandbox/wake/sandboxAway";
import { directMode } from "../../../client/directory/directState";
import { platformHealth } from "../../../lib/platform/platformHealth";
import { useBrowsersQuery } from "../../../features/browsers/browsersQuery";
import { desktopsSummary, useDesktopQuery } from "../../../features/desktop/desktopQuery";
import { usePanels } from "../../../models/extensions/usePanels";
import { previewHealthyCount, previewOpenCount } from "../../../models/preview/previewModel";
import { useLiveLinks } from "../../../models/sandbox/devices/useLiveLinks";
import { usePorts } from "../../../models/sandbox/environment/usePorts";
import { useTerminalActivity } from "../../../features/terminal/useTerminalActivity";
import { useTerminalPanel } from "../../../models/terminal/useTerminalPanel";
import { useTerminalDoor } from "../../../components/heldPlace";
import { quietRunRows } from "../../../models/terminal/quietRuns";
import { commandShortcut } from "../../../workbench/commands/useCommands";
import { sectionReachable } from "../../../workbench/views/registry";
import { browsersPinned } from "../../../workbench/browsers/browsersSurface";
import { browsersChip, portsChip, type RuntimeChip, terminalChip, vpnChip } from "./runtimeChips";

// The facts behind the rail's tool tiles (runtimeChips.ts, drawn by RailTools.vue at the folded rail's foot). Always-on
// and loosely polled, so a tile's dot arrives mid-turn.

export interface RuntimeChips {
    /** Left to right: the terminal first, which stays, so the chips that come and go never move it. */
    readonly chips: ComputedRef<readonly RuntimeChip[]>;
    readonly toggleTerminal: () => void;
    /** A stalled sandbox has no shell to open; the terminal's chip goes inert until it answers. */
    readonly reachable: Ref<boolean>;
    /** Intentic's servers not answering, or the window open without them: the offline chip, which keeps the bar up. */
    readonly offline: ComputedRef<boolean>;
}

export function useRuntimeChips(): RuntimeChips {
    const route = useRoute();
    // Whether the reader is on that page or below it, in whichever frame.
    const showing = (link: PageLink): boolean => {
        const shown = linkOf(route.path);
        return shown !== undefined && pageCovers(link, shown);
    };

    const { canShip } = useTier();
    const sandbox = useSandbox();
    // A shell opens as soon as terminals do, which can be before the rest of a starting sandbox.
    const reachable = computed(() => sandbox.reachable.value || areaReachable(`terminals`));
    const terminal = useTerminalPanel();
    const terminalDoor = useTerminalDoor();
    const activity = useTerminalActivity();
    const { sessions: browsers } = useBrowsersQuery();
    const desk = useDesktopQuery();
    const desktops = computed(() => desktopsSummary(desk.state.value));
    const { panels } = usePanels();
    const { forwarded } = usePorts();
    const { links: vpnLinks } = useLiveLinks(`vpn`);

    const chips = computed<readonly RuntimeChip[]>(() =>
        [
            // A PTY is the whole sandbox, so ship-tier only, on a hands-off sandbox too: someone who lets it ship by
            // itself may still want a shell. An organisation may keep it to its admins.
            canShip.value && terminalDoor.value
                ? terminalChip({
                      count: activity.count.value,
                      summary: activity.summary.value,
                      quiet: quietRunRows(),
                      open: terminal.shown.value,
                      keys: commandShortcut(`terminal.toggle`),
                  })
                : undefined,
            browsersChip({
                sessions: browsers.value,
                apps: previewHealthyCount(panels.value, forwarded.value),
                appsOpen: previewOpenCount(panels.value, forwarded.value, browsersPinned.value.flatMap((tab) => (tab.kind === `preview` ? [tab.id] : []))),
                // The daemon lets nobody below maintainer drive the desktop.
                desktopWindows: canShip.value ? (desktops.value.windows ?? 0) : undefined,
                desktopTab: desktops.value.tab,
                appsLabel: t(`run.view.title`),
                here: showing(page.browsers()),
            }),
            portsChip({ ports: forwarded.value.map((entry) => entry.port), here: showing(page.sandboxSettings(`ports`)) }),
            vpnChip({
                names: vpnLinks.value.filter((link) => link.state === `connected`).map((link) => link.id),
                here: showing(page.capabilities(`vpn`)),
            }),
        ]
            .filter((chip) => chip !== undefined)
            // A chip whose page this reader cannot open (a guest's fence) would only answer with a bounce.
            .filter((chip) => chip.to === undefined || sectionReachable(here(chip.to))),
    );

    const offline = computed(() => platformHealth.down.value || directMode.value);
    return { chips, toggleTerminal: () => terminal.toggle(), reachable, offline };
}
