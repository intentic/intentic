import type { ViewBadge } from "@intentic/extension-api";
import type { IconName } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, type ComputedRef, type Ref } from "vue";
import { useTier } from "../../client/sandbox/useTier";
import { extensionsLoaded } from "../../extension-host/loader";
import { asksClaim } from "../../features/asks/askSources";
import { useAsks } from "../../features/asks/useAsks";
import { inboxClaims } from "../../features/inbox/inboxSources";
import { runBadgeOf } from "../../features/run/runBadge";
import { useRunLanes } from "../../features/run/useRunLanes";
import { devicesWorking } from "../../models/sandbox/devices/work/deviceWork";
import { pushBadge } from "../../features/workspace/push/pushBadge";
import { here, page } from "../../lib/routes/links";
import { usePushFlow } from "../../models/changes/usePushFlow";
import { useCapabilities } from "../../models/capabilities/useCapabilities";
import { useNeedsLook } from "../../models/changes/needsLook";
import { useChanges } from "../../models/changes/useChanges";
import { usePanels } from "../../models/extensions/usePanels";
import { agentsBadge } from "../../models/fleet/board/agentsTile";
import { RUNS_RAIL_POLL_MS } from "../../models/runs/useRunTargets";
import { useSyncHealth } from "../../models/sandbox/devices/useDevices";
import { useMessagesBadges } from "../../models/messages/useMessages";
import { outgoingMark, outgoingSummary } from "../../models/workspace/push/outgoingWork";
import {
    type ActiveExtension,
    activationBadge,
    ASKS_VIEW_ID,
    detectActivations,
    MESSAGES_VIEW_ID,
    extensionPath,
    railRank,
    RUN_VIEW_ID,
    sectionReachable,
} from "../../workbench/views/registry";
import { useVocabulary } from "../../workbench/views/vocabulary";
import type { RailTile } from "./railMemory";

// THE RAIL'S TILES, for both rails that draw them: the desktop's (ShellDesktop.vue) and the phone's on its board
// (MobileRail.vue). One derivation per tile and per badge, so a count the desktop tile wears is the count the phone's
// wears, and neither shell can learn a new rule the other misses.

// RailTile supplies id, route, label and icon: RAIL_GROUPS ranks the id; repository tiles render initials without an icon.
export interface SectionTile extends RailTile {
    // Same shape core sections and extensions both fill, so the rail renders one badge element.
    readonly badge?: ViewBadge;
    // A standing fact about the tile (not news); today only the Agents tile's cross-sandbox scope uses it.
    readonly note?: { readonly icon: IconName; readonly text: string };
    // Set on a held tile for a tile not yet loaded: dim, inert, never badged (railMemory.ts).
    readonly ghost?: boolean;
}

// One tile tooltip combines badge, running work and standing facts; nested badge tooltips would overlap it.
export const tileParts = (tile: SectionTile): string[] =>
    [tile.badge?.tooltip, tile.badge?.running, tile.note?.text].flatMap((part) => (part === undefined || part === `` ? [] : [part]));
// The accessible name: the only place a phone, which has no hover, spells out what the corner marks say.
export const tileLabel = (tile: SectionTile): string => [tile.label, ...tileParts(tile)].join(` · `);

// One tile per extension activation, each part added only when the activation states it.
const extensionTile = (active: ActiveExtension): SectionTile => {
    const { extension, activation } = active;
    let tile: SectionTile = { id: extension.id, to: extensionPath(extension, activation), label: activation.title };
    if (activation.icon !== undefined) {
        // SAFETY: Activation.icon is an open string in the extension API, trusted to name an app icon; RailIcon
        // validates it (sectionIcon) and falls back to initials before drawing.
        tile = { ...tile, icon: activation.icon as IconName };
    }
    if (activation.monogram !== undefined) {
        tile = { ...tile, monogram: activation.monogram };
    }
    const badge = activationBadge(active);
    return badge === undefined ? tile : { ...tile, badge };
};

// The Workspace tile's badge, mirroring the panel's own priority: uncommitted count (size matters) before an outgoing
// push (a glyph, since size doesn't); a push in flight comes first, being this tile's only sign of it outside the panel.
// Hands-off, work the sandbox is saving and backing up by itself is no count: only what needs a look is (needsLook.ts).
function useWorkspaceBadge(): ComputedRef<ViewBadge | undefined> {
    const changes = useChanges();
    const needsLook = useNeedsLook();
    const pushFlow = usePushFlow();
    const words = useVocabulary();
    return computed<ViewBadge | undefined>(() => {
        // Orthogonal to whatever the badge SAYS: a running mark is drawn beside the tile, so a land rides whichever badge
        // wins below and stands alone when none does — the count is still 0 until the patch is in the tree.
        const landing: Pick<ViewBadge, `running`> = changes.landing.value === undefined ? {} : { running: changes.landing.value };
        const push = pushBadge(pushFlow.running.value, pushFlow.question.value, pushFlow.held.value);
        if (push !== undefined) {
            return { ...push, ...landing };
        }
        if (!needsLook.value) {
            return changes.landing.value === undefined ? undefined : landing;
        }
        if (changes.count.value > 0) {
            return {
                count: changes.count.value,
                tooltip: words.value.pendingChanges(changes.count.value),
                ...landing,
            };
        }
        const work = changes.outgoing.value;
        if (work === undefined) {
            return changes.landing.value === undefined ? undefined : landing;
        }
        return { mark: outgoingMark(work), tooltip: outgoingSummary(work), ...landing };
    });
}

// THE MACHINES THIS SANDBOX REACHES, said on the Connections door (2026-12-19; a Devices tile of its own until then, which
// the Connections page's Devices filter replaced): the count of ports another of your sandboxes took, and the turning mark
// while one of the machines is being worked on, since an agent update outlives the page that pressed it by a minute or
// more (models/sandbox/devices/work/deviceWork.ts).
export function useConnectionsBadge(): ComputedRef<ViewBadge | undefined> {
    const t = useT();
    const { heldPorts } = useSyncHealth();
    return computed<ViewBadge | undefined>(() => {
        const held = heldPorts.value.length;
        const running = devicesWorking();
        if (held === 0) {
            return running === undefined ? undefined : { running };
        }
        const count: ViewBadge = { count: held, tone: `info`, tooltip: t(`shell.shellDesktop.portsTaken`, { count: held }, held) };
        return running === undefined ? count : { ...count, running };
    });
}

// THE CONVERSATIONS WITH OTHER SANDBOXES AND PEOPLE (features/messages/), a messenger's tile for a reader the daemon shows
// threads to, badged with what waits on them, unread messages, contact requests and contacts' tasks waiting for an Allow,
// as one count. A signal tile (registry.ts): kept by a pin, and on the rail by itself while that count is above zero. A
// guest is shown no thread: no tile then.
function useMessagesTile(): ComputedRef<SectionTile | undefined> {
    const t = useT();
    const { isGuest } = useTier();
    const { tab } = useMessagesBadges();
    return computed<SectionTile | undefined>(() => {
        if (isGuest.value) {
            return undefined;
        }
        const tile: SectionTile = { id: MESSAGES_VIEW_ID, to: here(page.messages()), label: t(`sandbox.messages.view.title`), icon: `users` };
        const waiting = tab.value;
        return waiting === 0 ? tile : { ...tile, badge: { count: waiting, tooltip: t(`sandbox.messages.view.waiting`, { count: waiting }, waiting) } };
    });
}

// THE RUN TILE'S BADGE (runBadge.ts): what runs, and what stopped with an error, read off the Run view's own lanes for a
// reader who may run things, whether the tile is on the rail or behind More: Run is a signal tile (registry.ts), so this
// badge is what brings it onto the rail. The computers asked seldom (RUNS_RAIL_POLL_MS), and as often as the view asks
// while it is open.
function useRunBadge(shown: Ref<boolean>): ComputedRef<ViewBadge | undefined> {
    const { lanes } = useRunLanes(shown, RUNS_RAIL_POLL_MS);
    return computed(() => (shown.value ? runBadgeOf(lanes.value) : undefined));
}

// EVERY SECTION TILE, ranked by RAIL_GROUPS: the core sections (Agents, the Workspace, Messages), then
// one tile per rail-surface extension activation, less whatever this reader cannot open. `leading` is a shell's own
// extra (the desktop's docked Chat tile), ranked with the rest. Which of these a rail draws is the rail's business: the
// desktop's and the phone's both keep only what is pinned, permanent or badging (railSplit.ts), the rest behind More.
export function useSectionTiles(leading: () => readonly SectionTile[] = () => []) {
    const { panels, loaded: panelsRead } = usePanels();
    const { capabilities, loaded: capabilitiesRead } = useCapabilities();
    // Run's count is ship-tier only: below maintainer the daemon refuses what it is for.
    const { canShip } = useTier();
    // The audience's words for the core tiles that have maker names (Files); Agents keeps its own.
    const words = useVocabulary();
    const workspaceBadge = useWorkspaceBadge();
    const messagesTile = useMessagesTile();
    const activations = computed(() => detectActivations(panels.value, capabilities.value));
    // Run is ship-tier work (it starts programs on the owner's computers), so only that tier pays for its count.
    const runShown = computed(() => canShip.value && activations.value.some(({ extension }) => extension.id === RUN_VIEW_ID));
    const runBadge = useRunBadge(runShown);
    // THE ASKS TILE'S BADGE (features/asks/): what waits on a person that no other tile counts, read off the stores the
    // shell already holds, whether the tile is on the rail or behind More, since the badge is what brings it on.
    const { badge: asksBadge } = useAsks();
    const railTile = (active: ActiveExtension): SectionTile => {
        const tile = extensionTile(active);
        if (active.extension.id === ASKS_VIEW_ID) {
            return asksBadge.value === undefined ? tile : { ...tile, badge: asksBadge.value };
        }
        return active.extension.id === RUN_VIEW_ID && runBadge.value !== undefined ? { ...tile, badge: runBadge.value } : tile;
    };
    const tiles = computed<readonly SectionTile[]>(() => {
        // The badge from agentsTile.ts. RailIcon draws by section identity; these
        // generic names remain the fallback vocabulary.
        let agents: SectionTile = { id: `agents`, to: here(page.agents()), label: words.value.agents, icon: `robot` };
        if (agentsBadge.value !== undefined) {
            agents = { ...agents, badge: agentsBadge.value };
        }
        const workspace: SectionTile = { id: `workspace`, to: here(page.workspace()), label: words.value.workspace, icon: `file-tree` };
        return (
            [
                ...leading(),
                agents,
                workspaceBadge.value === undefined ? workspace : { ...workspace, badge: workspaceBadge.value },
                ...(messagesTile.value === undefined ? [] : [messagesTile.value]),
                ...activations.value
                    // Only rail-surface extensions get a tile; per-repo panels open from the Workspace tree instead. A view
                    // that is an Inbox source's detail opens from the Inbox's rows (features/inbox/), and an Asks source's
                    // from the Asks page (features/asks/), not a tile of its own.
                    .filter(({ extension, owner }) => extension.surface === `rail` && !inboxClaims(owner, extension.id) && !asksClaim(owner, extension.id))
                    .map(railTile),
            ]
                // A section this reader cannot open belongs on no rail and in no menu.
                .filter((tile) => sectionReachable(tile.to))
                .toSorted((left, right) => railRank(left.id) - railRank(right.id))
        );
    });
    // True once extensions have run and panels and capabilities have answered; before that, and while either read has
    // failed, a missing tile is only not known, so the rail keeps the tiles it remembers (useRailMemory). A read this
    // reader's access refuses (`idle`, useSandboxQuery) has answered too: it brings no tile, and waiting on it held the
    // remembered ones for good.
    const answered = (read: { readonly state: string }): boolean => read.state === `ready` || read.state === `idle`;
    const settled = computed(() => extensionsLoaded.value && answered(panelsRead.value) && answered(capabilitiesRead.value));
    return { tiles, settled };
}
