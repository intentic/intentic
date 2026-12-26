import { useTheme } from "@intentic/ui/theme";
import { computed, onScopeDispose, ref, watch } from "vue";
import { laneOf } from "../../models/agent-status/agentStatus-lanes";
import { runStackOf } from "@intentic/sandbox-contract/models/agent-stack";
import { callsFor } from "@intentic/sandbox-contract/models/board/places";
import { heardBy, type Reader } from "@intentic/sandbox-contract/schemas/agent-people";
import { useAuth } from "../../client/auth/useAuth";
import { useTier } from "../../client/sandbox/useTier";
import { type AgentStanding, turnWorking } from "../../models/agent-status/agentStatus-standing";
import { agentsAttention } from "../../models/fleet/board/agentsTile";
import { isOpenAlert } from "@intentic/sandbox-contract/schemas/alerts";
import { useAlertDesk } from "../../models/alerts/useAlertDesk";
import { parentOf } from "../../models/agent-status/ownership";
import { type FleetAgent, fleet } from "../../models/fleet/useAgents-fleet";
import { heldHeard, heldWakes, rosterHeard } from "../../models/fleet/useAgents-registry";
import { localFace } from "../../app/environments/local";
import { embedded } from "../../app/environments/nativeApp";
import { activeSandboxId } from "../../app/storage/activeSandbox";
import { useSandbox } from "../../client/sandbox/useSandbox";
import { useSandboxAvailability } from "../../features/sandbox/overview/useSandboxAvailability";
import { floatingWindowPanel } from "../../workbench/window/floating";
import { type Chime, ringOnce } from "../../workbench/browser-tab/chimes";
import { showDesktopBadge } from "./desktopBadge";
import { readerBack, settleDesktop, tellDesktop } from "./desktopSignal";
import { ownTitle } from "../../workbench/browser-tab/ownTitle";
import { readerHere, readerIn } from "../../workbench/browser-tab/readerHere";
import { setOwnTitle, setTabLogo, setTabMark } from "./tabTitle";
import { chimeAsks, chimeFinished, tabStatus } from "../../workbench/browser-tab/tabPreferences";
import { newsHold } from "./newsHold";
import { type NewsItems, newsItemsBetween, type TabFrame, tabMark, tabOffline } from "./tabSignal";
import { justSetUp } from "../../models/sandbox/live/justSetUp";
import { useSkin } from "../../skins/useSkin";
import { countPlate } from "./tabIcon";

// The browser tab as a surface of the app (tabSignal.ts has the rules): what the fleet says the tab should show, and
// when it should ring. The page's own name comes from the router, and tabTitle.ts writes both. Inside the desktop app,
// whose window has no tab, the same mark goes on the app's icon (desktopBadge.ts) and the same news, for the same
// reader, becomes the system's notifications (desktopSignal.ts); each does nothing in a browser.

// A Stop the reader pressed files its card in Attention, which is no news to them.
const endedByHand = (agent: AgentStanding): boolean => agent.status === `stopping` || agent.status === `stopped`;

// Only the calls that wait on the reader (board/places.ts callsFor): a card in somebody else's conversation is theirs to hear.
const askKeys = (agents: readonly FleetAgent[], reader: Reader): ReadonlySet<string> => {
    const byId = new Map(agents.map((agent) => [agent.id, agent] as const));
    return new Set(
        callsFor(agents, reader)
            .filter((call) => {
                const agent = byId.get(call.id);
                return agent !== undefined && !endedByHand(agent);
            })
            .map((call) => call.id),
    );
};

// A turn the reader is waiting on: one a person started, not a workflow step's, nor a subagent's whose parent is on the
// board to hear how it went, and one they took part in or follow (agent-people.ts heardBy). Nor an automation's or an
// extension's run, which the board files at the foot of Finished as a routine (laneGroups.isRoutine), or folded away:
// an extension's carries no `origin` and names the person it runs for, so main's CI repair rang as a turn they had sent
// (2026-12-26). The daemon's pushes ask the same (push/push-audience.ts).
const awaited = (agent: FleetAgent, ids: ReadonlySet<string>, reader: Reader): boolean => {
    const parent = parentOf(agent.startedBy);
    return (
        runStackOf(agent) === undefined && agent.workflow === undefined && (parent === undefined || !ids.has(parent)) && heardBy(agent, reader, `finished`)
    );
};

// The turns awaited in this sandbox, split into those running and those settled in Finished.
const turnsOf = (sandbox: string, agents: readonly FleetAgent[], reader: Reader): Omit<TabFrame, `asks`> => {
    const ids = new Set(agents.map((agent) => agent.id));
    const awaitedHere = agents.filter((agent) => awaited(agent, ids, reader));
    const settled = awaitedHere.filter((agent) => !turnWorking(agent) && laneOf(agent) === `finished`);
    const keys = (of: readonly FleetAgent[]): ReadonlySet<string> => new Set(of.map((agent) => `${sandbox}/${agent.id}`));
    return { working: keys(awaitedHere.filter(turnWorking)), settled: keys(settled), landing: keys(settled.filter((agent) => agent.status === `landing`)) };
};

const NO_TURNS: Omit<TabFrame, `asks`> = { working: new Set(), settled: new Set(), landing: new Set() };

// Only the sandbox in front of the reader rings: what other sandboxes need is Home's to show.
const frameOf = (reader: Reader): TabFrame => {
    const sandbox = activeSandboxId.value;
    const asks = new Map<string, ReadonlySet<string>>();
    if (sandbox === undefined) {
        return { asks, ...NO_TURNS };
    }
    if (heldHeard.value) {
        asks.set(`${sandbox}#held`, new Set(heldWakes.value.map((wake) => wake.id)));
    }
    if (!rosterHeard.value) {
        return { asks, ...NO_TURNS };
    }
    asks.set(sandbox, askKeys(fleet.value, reader));
    return { asks, ...turnsOf(sandbox, fleet.value, reader) };
};

/**
 * Keeps the browser tab telling the fleet's news for as long as the caller's scope lives. A runner of the
 * session's (editorRunners.ts); a popped-out panel's window names itself (FloatingSection.vue) and is left alone.
 */
export const startBrowserTab = (): void => {
    if (floatingWindowPanel.value !== undefined) {
        return;
    }
    // A window on this computer: its agents ask and finish as a sandbox's do, and it has no sandbox to be offline.
    const face = localFace();
    // The title is read in the tab strip while the tab is in the background, so its "offline" still arrives there.
    const availability = face === undefined ? useSandboxAvailability(undefined, { whileHidden: true }) : undefined;
    const { active, connection } = useSandbox();
    // Answered before, here or anywhere: a sandbox still being set up has never announced, and is not "Offline".
    // One /setup opened moments ago counts as still being set up until it answers here (justSetUp.ts).
    const seen = computed(() => connection.value.everOnline || ((active.value?.lastSeenAt ?? null) !== null && !justSetUp(active.value?.id)));
    // A turn finished while the reader was elsewhere; over once they are in a window on this sandbox. A window on another
    // one says nothing of it, and took the mark off the one tab that did.
    const doneAway = ref(false);
    const readerOnThis = computed(() => readerIn(activeSandboxId.value));
    watch(
        readerOnThis,
        (here) => {
            if (here) {
                doneAway.value = false;
            }
        },
        { immediate: true },
    );

    const { user } = useAuth();
    const { canShip } = useTier();
    const frame = computed(() => frameOf({ email: user.value?.email, operates: canShip.value }));
    // Told to a reader who is away: news that has stood (newsHold.ts).
    const ring = (news: NewsItems): void => {
        if (news.asked.length === 0 && news.finished.length === 0) {
            return;
        }
        if (news.finished.length > 0) {
            doneAway.value = true;
        }
        // Inside the phone app a page out of sight stays silent: the app's own notification rings for the same news.
        if (embedded()) {
            return;
        }
        // One sound for one telling: an ask outranks a finish that arrived with it.
        let chime: Chime | undefined;
        if (news.asked.length > 0 && chimeAsks.value) {
            chime = `asks`;
        } else if (news.finished.length > 0 && chimeFinished.value) {
            chime = `finished`;
        }
        if (chime !== undefined) {
            void ringOnce(chime);
        }
        tellDesktop(news, chime !== undefined);
    };
    const held = newsHold();
    let due: ReturnType<typeof setTimeout> | undefined;
    const tell = (): void => {
        clearTimeout(due);
        ring(held.take(frame.value, Date.now()));
        const next = held.next(frame.value);
        // allow(product-polling): one timer for the soonest news still settling, which no event marks
        due = next === undefined ? undefined : setTimeout(tell, Math.max(0, next - Date.now()));
    };
    const letGo = (): void => {
        clearTimeout(due);
        held.clear();
    };
    watch(
        readerHere,
        (here) => {
            if (here) {
                letGo();
                readerBack();
            }
        },
        { immediate: true },
    );
    watch(frame, (after, before) => {
        // An ask answered from the phone takes its notification down wherever the reader is.
        settleDesktop(after);
        if (readerHere.value) {
            return;
        }
        held.read(newsItemsBetween(before, after), after, Date.now());
        tell();
    });
    onScopeDispose(letGo);

    // The rail's count chip in the look on screen, read again whenever the look changes: the scheme and the skin both
    // repaint it, and each is on <html> before this runs (they apply synchronously).
    const { scheme } = useTheme();
    const { skin } = useSkin();
    const plate = ref(countPlate());
    watch([scheme, skin], () => {
        plate.value = countPlate();
    });
    const { front: alert } = useAlertDesk();
    const shown = computed(() => {
        if (!tabStatus.value) {
            return undefined;
        }
        const mark = tabMark({
            alert: alert.value !== undefined && isOpenAlert(alert.value) ? alert.value.title : undefined,
            asks: agentsAttention.value,
            offline: availability !== undefined && tabOffline(availability.value, seen.value),
            doneAway: doneAway.value,
            working: fleet.value.some(turnWorking),
        });
        // The same count as the Agents tile, so the same colour: the tab's disc and the taskbar's overlay wear its plate.
        return mark?.kind === `asks` && plate.value !== undefined ? { ...mark, plate: plate.value } : mark;
    });
    watch(shown, (mark) => setTabMark(mark), { immediate: true });
    watch(ownTitle, (title) => setOwnTitle(title), { immediate: true });
    // The open sandbox's logo stands in for the lotus whether or not the tab shows the fleet's marks, on the tab and on
    // the desktop app's icon alike.
    const logo = computed(() => active.value?.image ?? undefined);
    watch(logo, (image) => setTabLogo(image), { immediate: true });
    // The open sandbox owns the desktop app's taskbar button, so a pin made from it is that sandbox's (badge.rs). Its id
    // is known from storage before its row has loaded, and saying so keeps the button where it is through a page load
    // rather than moving it to the app's own and back.
    const sandbox = computed(() => {
        const id = active.value?.id ?? activeSandboxId.value;
        return id === undefined || face !== undefined ? undefined : { id, name: active.value?.id === id ? active.value.name : undefined };
    });
    // This computer's page shares the app's button with the workspace, each wearing its own mark while it is the one
    // drawn; a folder's window has a button of its own, which the app marks for nobody.
    if (face === undefined || face.home === true) {
        watch([shown, logo, sandbox], ([mark, image, open]) => showDesktopBadge(mark, image, open), { immediate: true });
        onScopeDispose(() => showDesktopBadge(undefined));
    }
    onScopeDispose(() => {
        setTabLogo(undefined);
        setTabMark(undefined);
        setOwnTitle(undefined);
    });
};
