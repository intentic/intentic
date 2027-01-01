import { useTheme } from "@intentic/ui/theme";
import { computed, onScopeDispose, ref, watch } from "vue";
import { sandboxNow } from "../../models/agent-status/sandboxClock";
import { turnWorking } from "../../models/agent-status/agentStatus-standing";
import { agentsAttention } from "../../models/fleet/board/agentsTile";
import { isOpenAlert } from "@intentic/sandbox-contract/schemas/alerts";
import { useAlertDesk } from "../../models/alerts/useAlertDesk";
import { fleet } from "../../models/fleet/useAgents-fleet";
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
import { freshNews, type NewsItem } from "./fleetNews";
import { tabMark, tabOffline } from "../../workbench/browser-tab/tabSignal";
import { useFleetNews } from "./useFleetNews";
import { lastSetUp, startingFirst } from "../../models/sandbox/live/justSetUp";
import { useSkin } from "../../skins/useSkin";
import { countPlate } from "../../workbench/browser-tab/tabIcon";

// The browser tab as a surface of the app (tabSignal.ts has the rules): what the fleet says the tab should show, and
// when it should ring. The page's own name comes from the router, and tabTitle.ts writes both. Inside the desktop app,
// whose window has no tab, the same mark goes on the app's icon (desktopBadge.ts) and the same news, for the same
// reader, becomes the system's notifications (desktopSignal.ts); each does nothing in a browser.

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
    // One a setup here waits on, or opened moments ago, counts as still being set up until it answers here (justSetUp.ts).
    const seen = computed(() => connection.value.everOnline || ((active.value?.lastSeenAt ?? null) !== null && !startingFirst(active.value?.id)));
    // Endings told to a reader who was elsewhere, by their news: over once they are in a window on this sandbox, or once
    // the card says it no more (opened on a phone). A window on another sandbox says nothing of this one's.
    const toldAway = ref<ReadonlySet<string>>(new Set());
    const readerOnThis = computed(() => readerIn(activeSandboxId.value));
    watch(
        readerOnThis,
        (here) => {
            if (here) {
                toldAway.value = new Set();
            }
        },
        { immediate: true },
    );

    const news = useFleetNews();
    // A setup that ended while the reader was in another tab, which goes on watching for it there (useRegistryWatch.ts).
    const setUpAway = ref(false);
    watch(lastSetUp, () => {
        setUpAway.value = !readerHere.value;
    });
    const doneAway = computed(() => setUpAway.value || news.value.some((item) => toldAway.value.has(item.id)));
    // Told to a reader who is away: news their windows had not carried before.
    const ring = (fresh: readonly NewsItem[]): void => {
        if (fresh.length === 0) {
            return;
        }
        const finished = fresh.filter((item) => item.kind === `finished`);
        toldAway.value = new Set([...toldAway.value, ...finished.map((item) => item.id)]);
        // Inside the phone app a page out of sight stays silent: the app's own notification rings for the same news.
        if (embedded()) {
            return;
        }
        // One sound for one telling: an ask outranks a finish that arrived with it.
        let chime: Chime | undefined;
        if (finished.length < fresh.length && chimeAsks.value) {
            chime = `asks`;
        } else if (finished.length > 0 && chimeFinished.value) {
            chime = `finished`;
        }
        if (chime !== undefined) {
            void ringOnce(chime);
        }
        tellDesktop(fresh, chime !== undefined);
    };
    // Since when the reader is away, on the sandbox's clock; undefined while they are here.
    let awaySince: number | undefined;
    watch(
        readerHere,
        (here) => {
            awaySince = here ? undefined : sandboxNow();
            if (here) {
                setUpAway.value = false;
                readerBack();
            }
        },
        { immediate: true },
    );
    const known = new Set<string>();
    watch(
        news,
        (items) => {
            // What was answered or read elsewhere takes its notification down wherever the reader is.
            settleDesktop(items);
            const fresh = awaySince === undefined ? [] : freshNews(items, known, awaySince);
            for (const { id } of items) {
                known.add(id);
            }
            ring(fresh);
        },
        { immediate: true },
    );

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
