import { sandboxRef, sandboxScopeGuard } from "@intentic/extension-api";
import { computed, ref } from "vue";
import { messageOr } from "@intentic/ui/async";
import { t } from "@intentic/ui/i18n";
import { discardAgent, invalidateAgentAction, stopAgent } from "../../../models/fleet/agentActions";
import { landByHand, refusalWords } from "../../../models/fleet/presses/landPress";
import { refreshAcross } from "../../../models/sandbox/live/fleetAcross";
import { otherFleet } from "../../../models/fleet/fleetScope";
import { unregistered } from "../../../models/agent-status/agentStatus-standing";
import { hold, pendingOn } from "../../../models/fleet/useAgents-provisional";
import { dropActionFor, type DropAction, type DropTarget, type PendingAction } from "./laneDrop";
import { useAgents } from "../../../models/fleet/useAgents";
import { useNotifications } from "../../../workbench/notifications/notifications";
import type { FleetAgent } from "../../../models/fleet/useAgents-fleet";
import type { OwnerHold } from "../../../models/conversations/review/ownerHold";
import { keepDeleted, restoreAndLand } from "../../../models/fleet/ownerHoldActions";
import { asksFirst, cleared, type ForeignPress } from "../../../models/fleet/presses/foreignPress";
import { handBackConflict } from "../../../models/fleet/presses/handBack";

// Pointer-driven card drag: Pointer Events (not HTML5 drag-and-drop) give a real AgentCard ghost, Escape-to-cancel, and
// DOM hit-testing for the drop target. A drop never assigns a lane: it runs the action, and the action claims the card
// (useAgents-provisional), so the card moves in the frame of the drop and the roster only confirms it or takes it back.
// Mouse and pen only; touch stacks the lanes instead. Module-level singleton, like useAgents and useChat.

// Far enough that a click with a shaky hand still opens the card.
const DRAG_THRESHOLD_PX = 5;

const { fleet, refresh, notice, stopWatching, stopJob, agentById } = useAgents();
const { say } = useNotifications();

// An id and its box: agent ids are minted per daemon, so the same id can be on two cards from two sandboxes, and
// resolving by id alone could act on the wrong one's card.
// allow(module-state): one pointer gesture, which its own pointerup ends; nothing of it outlives the drag
const draggedId = ref<string | undefined>(undefined);
// allow(module-state): one pointer gesture, which its own pointerup ends; nothing of it outlives the drag
const draggedBox = ref<string | undefined>(undefined);
// allow(module-state): one pointer gesture, which its own pointerup ends; nothing of it outlives the drag
const dragging = ref(false);
// allow(module-state): one pointer gesture, which its own pointerup ends; nothing of it outlives the drag
const pointer = ref({ x: 0, y: 0 });
// allow(module-state): one pointer gesture, which its own pointerup ends; nothing of it outlives the drag
const over = ref<DropTarget | undefined>(undefined);
// allow(module-state): one pointer gesture, which its own pointerup ends; nothing of it outlives the drag
const ghostWidth = ref(0);

// Resolved live against the roster, not snapshotted at grab time, so a turn ending mid-drag retracts its Stop action.
// Read from the roster the card came from (via draggedBox), never from whichever answers to the id first.
const dragged = computed<FleetAgent | undefined>(() =>
    draggedBox.value === undefined
        ? fleet.value.find((agent) => agent.id === draggedId.value)
        : otherFleet.value.find((agent) => agent.id === draggedId.value && agent.sandboxId === draggedBox.value),
);

const action = computed<DropAction | undefined>(() =>
    dragged.value === undefined || over.value === undefined ? undefined : dropActionFor(dragged.value, over.value),
);

// Does this target accept the card in flight? Drives every lane's droppable affordance.
const accepts = (target: DropTarget): boolean => dragged.value !== undefined && dropActionFor(dragged.value, target) !== undefined;

// The ghost rides the pointer from the point the card was grabbed, so it doesn't jump under the cursor.
let grabOffset = { x: 0, y: 0 };
let origin = { x: 0, y: 0 };
let listeners: AbortController | undefined;
let suppressOpen = false;

const ghostStyle = computed(() => ({
    width: `${ghostWidth.value}px`,
    transform: `translate3d(${pointer.value.x - grabOffset.x}px, ${pointer.value.y - grabOffset.y}px, 0)`,
}));

// A drag's pointerup also lands as a click on the source card; the board asks this before opening the agent, the same
// handshake titleEdit uses to protect its blur-commit.
const consumeSuppressedOpen = (): boolean => {
    if (!suppressOpen) {
        return false;
    }
    suppressOpen = false;
    return true;
};

// The ghost is pointer-events:none, so the board underneath answers the hit test.
const targetAt = (x: number, y: number): DropTarget | undefined => {
    const zone = document.elementFromPoint(x, y)?.closest(`[data-drop]`);
    const value = zone instanceof HTMLElement ? zone.dataset[`drop`] : undefined;
    return value === `attention` || value === `active` || value === `finished` || value === `discard` ? value : undefined;
};

const cancel = (): void => {
    listeners?.abort();
    listeners = undefined;
    draggedId.value = undefined;
    draggedBox.value = undefined;
    dragging.value = false;
    over.value = undefined;
};

// One runner for land and reland (landPress.landByHand, which the chat list's menu shares): same claim on the card, same
// refusal notice, same refresh. Only the rung it measures from differs, as one argument rather than a parallel path.
const runLand = async (id: string, chosen: `land` | `reland`, at?: string): Promise<void> => {
    const refused = await landByHand(id, chosen, at);
    if (refused !== undefined) {
        notice.value = refused;
    }
};

const runAction = async (id: string, chosen: PendingAction, at?: string): Promise<void> => {
    if (chosen === `stop`) {
        await stopAgent(id, at);
        return;
    }
    if (chosen === `unwatch`) {
        // The store's own optimistic write moves the card out of Active on press (useAgents.stopWatching), so nothing
        // else is needed here. Refused for a card in another box (laneDrop's NEEDS_THIS_BOX), since this store is the
        // active daemon's roster.
        //
        // A watch armed for a job waits on that job's exit, so the job is what this press ends (which disarms its watch
        // first): disarming the watch alone left the command running in its pane with nothing left to end it, as an
        // `npm exec` sat at its prompt for hours after its card was cleared on 2026-10-04. Any other watch is disarmed.
        const agent = agentById(id);
        const armed = new Set((agent?.watches ?? []).map((watch) => watch.id));
        const held = (agent?.jobs ?? []).filter((job) => job.endedAt === undefined && job.watch !== undefined && armed.has(job.watch));
        await Promise.all(held.map((job) => stopJob(id, job.id)));
        if (held.length < armed.size) {
            await stopWatching(id);
        }
        return;
    }
    if (chosen === `land` || chosen === `reland`) {
        await runLand(id, chosen, at);
        return;
    }
    if (chosen === `resolve`) {
        // The turn does the rest: it rebases and resolves, and the auto-land at completion moves the card, so a send
        // that went says nothing here, and neither does one the chat already answered for (`dropped`). A refusal must,
        // since the board can't tell from `status: "conflict"` alone whether it is the user's to clear.
        // Through the review's own way in, so the review opened next shows the agent on it (queuedFix.ts).
        const ask = await handBackConflict(id);
        // A press that put the card right is an outcome, not a failure: it takes the floating receipt, leaving the
        // board's danger strip for the refusals it was written for.
        if (ask.kind === `settled`) {
            say(ask.why);
        }
        if (ask.kind === `refused`) {
            notice.value = ask.why;
        }
        return;
    }
    await discardAgent(id, at);
    await invalidateAgentAction(id, at);
};

// Which of the board's presses decide what becomes of the work, and so ask first on somebody else's card.
export const foreignPressOf = (chosen: PendingAction): ForeignPress | undefined =>
    chosen === `land` || chosen === `reland` || chosen === `restoreDeleted` ? `land` : chosen === `discard` ? `discard` : undefined;

// The card doesn't move lane here; the action's claim does, on the press, and the roster frame the action provokes
// confirms it. The action's own layer only withholds a second press on the same card until this one has answered.
const perform = async (id: string, chosen: PendingAction, at?: string, run: () => Promise<void> = () => runAction(id, chosen, at)): Promise<void> => {
    // Re-entry on the same card is a no-op, like useAsyncAction's: a card mid-action is pointer-inert.
    if (pendingOn(id, at) !== undefined) {
        return;
    }
    // Every press that lands (the button, the drop, the menu, Restore & land) or discards asks first when the
    // conversation is somebody else's (foreignPress), before the card is held: a no leaves it exactly as it was.
    const asks = foreignPressOf(chosen);
    if (asks !== undefined && asksFirst(id, at) && !(await cleared(asks, id, at))) {
        return;
    }
    const lift = hold(id, at, { action: chosen });
    notice.value = undefined;
    // After a switch the strip is the next sandbox's, which this press never touched.
    const current = sandboxScopeGuard();
    try {
        await run();
        // The action's own roster frame is already on its way; this just closes the gap on a quiet stream. Another box
        // has no stream to close, so its re-read is the only thing that moves the card.
        await (at === undefined ? refresh() : Promise.resolve(refreshAcross()));
    } catch (caught) {
        if (current()) {
            notice.value = messageOr(caught, t(`agents.useAgentDrag.didntWork`));
        }
    } finally {
        lift();
    }
};

// Stop, land, discard and unwatch act on state this browser already has and are reversible or already confirmed
// elsewhere; `resolve` spends a turn on unseen work from an easily-accidental gesture, so it confirms first. The review
// panel's own button doesn't ask, since a deliberate press there is already the answer.
const pendingResolve = sandboxRef<string | undefined>(() => undefined);

const confirmResolve = (): void => {
    const id = pendingResolve.value;
    pendingResolve.value = undefined;
    if (id !== undefined) {
        void perform(id, `resolve`);
    }
};

const cancelResolve = (): void => {
    pendingResolve.value = undefined;
};

// Shares `perform` with the drop rather than a second implementation, so the claim, notice and refresh can't drift.
// Skips the confirm dialog: a button press, unlike a drag, already states the action it is about to take.
const resolveNow = (id: string, at?: string): Promise<void> => perform(id, `resolve`, at);

// The two answers a card owes a land held by the owner's own deletion (ownerHoldActions), through the same runner so
// the claim, notice and refresh are the drop's. Keep deleted reports like Resolve (the turn does the rest); Restore &
// land like Land now.
const keepDeletedNow = (id: string, owner: OwnerHold, mainBranch: string | undefined): Promise<void> =>
    perform(id, `keepDeleted`, undefined, async () => {
        const ask = await keepDeleted(id, owner, mainBranch);
        if (ask.kind === `refused`) {
            notice.value = ask.why;
        }
    });
const restoreDeletedNow = (id: string, owner: OwnerHold, at?: string): Promise<void> =>
    perform(id, `restoreDeleted`, at, async () => {
        const result = await restoreAndLand(id, owner, at);
        if (!result.landed) {
            notice.value = refusalWords(result.conflicts);
        }
    });

// The ready card's "Land now": shares the same runner as resolveNow, with no confirm dialog since landing is reversible
// in the git sense (the branch keeps everything).
const landNow = (id: string, at?: string): Promise<void> => perform(id, `land`, at);

// The way back for a card whose landed work was discarded: same runner, no dialog, since this only restores work
// already reviewed once.
const relandNow = (id: string, at?: string): Promise<void> => perform(id, `reland`, at);

// A land pressed on a phone asks first, naming what it puts where: there a card's press sits under the thumb that
// scrolls the board, and "Land again" was pressed on work another agent had taken out on purpose, by a reader who could
// not tell what it would do. A desktop press states itself, as landNow says.
// What the confirm names is read off the card as it was pressed: its title and how many files its work touches.
export interface LandAsk {
    readonly id: string;
    readonly at: string | undefined;
    readonly chosen: `land` | `reland`;
    readonly title: string | undefined;
    readonly files: number | undefined;
}
const pendingLand = sandboxRef<LandAsk | undefined>(() => undefined);

// The card's Land now or Land again: straight through, or held for the confirm when `confirmFirst` (a phone).
const pressLand = (agent: Pick<FleetAgent, "id" | "sandboxId" | "title" | "diff">, chosen: LandAsk[`chosen`], confirmFirst: boolean): Promise<void> => {
    // Somebody else's conversation has a confirm of its own on the way (perform), which says all this one would.
    if (!confirmFirst || asksFirst(agent.id, agent.sandboxId)) {
        return perform(agent.id, chosen, agent.sandboxId);
    }
    pendingLand.value = { id: agent.id, at: agent.sandboxId, chosen, title: agent.title, files: agent.diff?.files };
    return Promise.resolve();
};

const confirmLand = (): void => {
    const ask = pendingLand.value;
    pendingLand.value = undefined;
    if (ask !== undefined) {
        void perform(ask.id, ask.chosen, ask.at);
    }
};

const cancelLand = (): void => {
    pendingLand.value = undefined;
};

// The fourth press to share `perform`, for a card's own readout rather than the drop or context menu. No dialog: the
// card already names the condition it's ending, and re-arming it is a sentence to the agent.
const unwatchNow = (id: string, at?: string): Promise<void> => perform(id, `unwatch`, at);

const onMove = (event: PointerEvent): void => {
    pointer.value = { x: event.clientX, y: event.clientY };
    if (!dragging.value) {
        if (Math.hypot(event.clientX - origin.x, event.clientY - origin.y) < DRAG_THRESHOLD_PX) {
            return;
        }
        dragging.value = true;
        suppressOpen = true;
    }
    // Without this a press-and-drag paints a text selection across the whole board.
    event.preventDefault();
    over.value = targetAt(event.clientX, event.clientY);
};

const onUp = (): void => {
    const id = draggedId.value;
    const at = draggedBox.value;
    const chosen = action.value;
    cancel();
    if (id === undefined || chosen === undefined) {
        return;
    }
    // The one drop that starts a turn confirms first; `resolve` is refused outright for a card in another box, so the
    // dialog only ever holds a local id.
    if (chosen === `resolve`) {
        pendingResolve.value = id;
        return;
    }
    void perform(id, chosen, at);
};

const onKey = (event: KeyboardEvent): void => {
    if (event.key === `Escape`) {
        cancel();
    }
};

// Arms a drag on pointerdown; it becomes one only once the pointer travels far enough, so a plain click still opens the
// agent.
const begin = (event: PointerEvent, agent: FleetAgent, card: HTMLElement): void => {
    // Ahead of every guard: a press on any card ends the previous drag's claim, or the suppression flag would outlive
    // its drag and swallow the next card's first click.
    suppressOpen = false;
    if (event.pointerType === `touch` || event.button !== 0) {
        return;
    }
    // A draft or refused send has no registry entry, so no drop on it could do anything.
    if (unregistered(agent.status)) {
        return;
    }
    const rect = card.getBoundingClientRect();
    grabOffset = { x: event.clientX - rect.left, y: event.clientY - rect.top };
    origin = { x: event.clientX, y: event.clientY };
    pointer.value = origin;
    ghostWidth.value = rect.width;
    draggedId.value = agent.id;
    draggedBox.value = agent.sandboxId;
    dragging.value = false;
    notice.value = undefined;
    listeners = new AbortController();
    const { signal } = listeners;
    window.addEventListener(`pointermove`, onMove, { signal });
    window.addEventListener(`pointerup`, onUp, { signal });
    window.addEventListener(`pointercancel`, cancel, { signal });
    window.addEventListener(`keydown`, onKey, { signal });
};

export function useAgentDrag() {
    return {
        dragged,
        dragging,
        draggedId,
        draggedBox,
        over,
        action,
        accepts,
        ghostStyle,
        begin,
        consumeSuppressedOpen,
        pendingResolve,
        confirmResolve,
        cancelResolve,
        resolveNow,
        keepDeletedNow,
        restoreDeletedNow,
        landNow,
        relandNow,
        pendingLand,
        pressLand,
        confirmLand,
        cancelLand,
        unwatchNow,
    };
}
