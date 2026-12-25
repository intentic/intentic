import { sandboxRef, sandboxValue } from "@intentic/extension-api";
import { useDevice } from "@intentic/ui";
import { computed, type ComputedRef, ref, type Ref, watch, type WatchSource } from "vue";
import { z } from "zod";
import { activeSandboxId } from "../../app/storage/activeSandbox";
import { storedJson, storedValue, storeJson, storeValue } from "../../app/storage/browserStorage";
import { addPendingTerminal, dropPendingTerminal, refreshTerminals } from "../../models/terminal/terminalsQuery";
import { isWork, KINDS } from "../../models/terminal/terminalMeta";
import {
    createTerminalSession,
    disposeTerminalSession,
    mountTerminalSession,
    parkTerminalSession,
    retintTerminalSession,
    retypeTerminalSession,
    tellTerminalPresence,
    type TerminalSession,
} from "./terminalSession";
import type { TerminalDoor } from "../../models/terminal/terminalDoor";
import { useTextSize } from "@intentic/ui/text-size";
import { useTheme } from "@intentic/ui/theme";
import { useSkin } from "../../skins/useSkin";
import { optionIsMeta } from "./terminalEditKeys";
import { onPhone } from "./touch/onPhone";
import { terminalFontPx } from "./touch/terminalFont";
import { createTerminalReveals } from "./terminalReveals";
import { onScreen } from "../../workbench/window/onScreen";
import { unclosed } from "./panel/closeLedger";
import { noteTyped, settleStops } from "./panel/terminalStops";
import { type EndingSource, type TabEnds, tabEnds } from "./panel/tabEnds";

// Multi-tab terminal state for the terminal panel: an instance per surface over one shared session cache. `kind` gates
// restart and the background-process split: process sessions tab only as log views, agent/job only once revealed.
// `groups` is the remembered arrangement intersected with what's listed.

export interface TerminalTab {
    readonly name: string;
    // Shown on the pill; absent shows the pill's position index instead.
    readonly label?: string;
    // false dims the pill (an untracked session) and offers it to the sweep; required, never merely unknown.
    readonly running: boolean;
    // Epoch ms of last output, 0 meaning unknown (not 1970); feeds the inactive sweep and the work popover's dates.
    readonly activityAt: number;
    // shell (numbered), panel (dev server), agent (Bash), job (daemon flow), process (background service), device/runner (remote).
    readonly kind: "shell" | "panel" | "agent" | "job" | "process" | "device" | "runner";
    // Present when this session is a declared extension process, addressing its /extensions start/stop routes.
    readonly extensionId?: string;
    readonly processName?: string;
    // What's running right now, absent at a bare prompt; the only thing that tells an idle shell from a live build.
    readonly command?: string;
    // How the pane's last program ended, once it has; absent while it runs.
    readonly exitCode?: number;
}

// A close with Undo and a Force quit are panel/tabEnds.ts's.
export interface TerminalTabsSource extends EndingSource {
    readonly list: () => Promise<TerminalTab[]>;
    readonly create?: () => string;
    // Where a tab dials when not the sandbox's own tmux (models/terminal/deviceTerminals.ts, runnerTerminals.ts); its end.
    readonly door?: (tab: TerminalTab) => TerminalDoor | undefined;
    readonly ended?: (name: string) => void;
    // A reactive read of what it lists beyond the daemon's list (a computer's foreground program); a change relists.
    readonly changes?: () => readonly string[];
}

// Shared session cache, one xterm+socket per name; disposed only when a session deliberately ends, or with the
// sandbox: a switch drops every cached socket. Sessions themselves keep running; reattaching replays their history.
const cache = sandboxValue(
    () => new Map<string, TerminalSession>(),
    (previous) => previous.forEach((session) => disposeTerminalSession(session)),
);

// The strips on screen now, each its instance's tabs. A cached session none of them tabs has nobody to show it.
const strips = new Set<Ref<TerminalTab[]>>();

const dropSession = (name: string): void => {
    const session = cache.value.get(name);
    if (session !== undefined) {
        disposeTerminalSession(session);
        cache.value.delete(name);
    }
};

// Live session behind a tab name, for surfaces acting on the terminal itself (copy/paste/scrollback).
export const terminalSessionOf = (name: string): TerminalSession | undefined => cache.value.get(name);

// Minted per sandbox scope, after the cache above is dropped; mounted surfaces watch it to reset and relist.
const epoch = sandboxRef(() => ({}));

// What a cached session holds as values rather than CSS, re-handed to every one when it changes: the text size re-types
// it (xterm draws glyphs at a size CSS can't rescale); the scheme, skin and a Mac's Option-as-Meta re-tint it; and the
// desktop app's word on this window, which the document's visibility misses for one in the tray, re-tells the daemon
// whether it is in sight (terminalPresence.ts).
const everySession = (source: WatchSource | WatchSource[], act: (session: TerminalSession) => void): void => {
    watch(source, () => cache.value.forEach(act));
};
everySession([useTextSize().scale, terminalFontPx], retypeTerminalSession);
everySession([useTheme().scheme, useSkin().skin, optionIsMeta], retintTerminalSession);
everySession(onScreen, tellTerminalPresence);

export interface TerminalTabs extends TabEnds {
    readonly order: Ref<TerminalTab[]>;
    // Strip order: ordered groups of session names; every name here is a session that exists.
    readonly groups: ComputedRef<string[][]>;
    // Whether this sandbox has answered: waiting, arrived, or refused; never reverts once arrived.
    readonly answer: Ref<"waiting" | "arrived" | "refused">;
    // Remembered strip shape, drawn as placeholders while `answer` is waiting; never rendered as real tabs.
    readonly remembered: ComputedRef<string[][]>;
    // Managed background processes (`process` kind) from the last list; the processes popover's rows.
    readonly processes: Ref<TerminalTab[]>;
    // Focused session; keystrokes land here and its group is the mounted pane.
    readonly activeName: Ref<string | undefined>;
    // Session an open request is still waiting for; undefined once it arrives or is superseded.
    readonly pending: Ref<string | undefined>;
    // Resolves true if attaching auto-created the first shell for an empty panel; never rejects.
    // `cwd` is where the empty panel's own shell starts, when it spawns one.
    readonly attach: (el: HTMLElement, awaited?: string, cwd?: string) => Promise<boolean>;
    readonly detach: () => void;
    readonly refresh: () => Promise<void>;
    // Focuses a session, relisting first if it isn't tabbed yet (a row's terminal button).
    readonly focus: (name: string) => Promise<void>;
    // Relists so a newly-appeared session tabs without mounting or stealing the active tab.
    readonly surface: () => Promise<void>;
    // Opens (and focuses) a background process's read-only log view as a tab.
    readonly viewProcess: (name: string) => Promise<void>;
    readonly switchTab: (name: string) => void;
    // Injects input into the active session, the same path as a keystroke (the touch extra-keys row).
    readonly sendInput: (data: string) => void;
    // Merges the named sessions into one split group at the first one's strip position.
    readonly joinTabs: (names: string[]) => void;
    // Moves one session out of its split group into its own tab, right after the group.
    readonly unsplit: (name: string) => void;
    // `cwd` is workspace-relative; absent starts the shell at the workspace root.
    readonly newTab?: (cwd?: string) => void;
    // Opens a fresh shell inside the named session's group, splitting the pane.
    readonly splitTab?: (name: string) => void;
    readonly restart?: () => void;
}

// A split layout as stored: lists of session names, anything else in it dropped.
const StoredGroupsSchema = z
    .array(z.unknown())
    .transform((groups) => groups.filter((group): group is string[] => Array.isArray(group) && group.every((name) => typeof name === `string`)));

// One surface's tab state. `storageKey` namespaces the remembered active tab and grouping; `onEmpty` fires when the
// last tab ends.
export const createTerminalTabs = (source: TerminalTabsSource, storageKey: string, onEmpty: () => void): TerminalTabs => {
    const activeKey = (): string => `ui-${storageKey}-terminal-active.${activeSandboxId.value ?? `local`}`;
    const groupsKey = (): string => `ui-${storageKey}-terminal-groups.${activeSandboxId.value ?? `local`}`;
    const order = ref<TerminalTab[]>([]);
    const processes = ref<TerminalTab[]>([]);
    // Process sessions the user opened a log view for; the only `process` sessions that appear in `order`.
    const viewedProcesses = new Set<string>();
    // Work sessions revealed by an explicit open, kept while the panel is closed (terminalReveals.ts).
    const revealed = createTerminalReveals(() => `ui-${storageKey}-terminal-revealed.${activeSandboxId.value ?? `local`}`);
    // Session an open request is still waiting to see listed; a second request supersedes the first.
    const pending = ref<string | undefined>(undefined);
    const activeName = ref<string | undefined>(undefined);
    let container: HTMLElement | undefined;
    // Session names whose hosts are currently in the container, the active group's members.
    let mountedNames: string[] = [];

    // A group that is not a list of names is skipped; storage that is off or unreadable reads as no splits.
    const readGroups = (): string[][] => storedJson(groupsKey(), StoredGroupsSchema) ?? [];
    // User's split layout per sandbox: which sessions sit together, kept even while a member is temporarily absent.
    const arrangement = ref<string[][]>(readGroups());
    // Storage may be unavailable (private mode); the in-memory ref still holds.
    const persistGroups = (): void => {
        storeJson(groupsKey(), arrangement.value);
    };

    // Arrangement intersected with what's actually listed, so a pill never points at an unmountable session.
    const groups = computed<string[][]>(() => {
        const listed = order.value.map((tab) => tab.name);
        const known = new Set(listed);
        const kept = arrangement.value.map((group) => group.filter((name) => known.has(name))).filter((group) => group.length > 0);
        const grouped = new Set(kept.flat());
        return [...kept, ...listed.filter((name) => !grouped.has(name)).map((name) => [name])];
    });

    // Strip shapes to draw while sessions are still arriving, since arrangement loads before the list does.
    const remembered = computed<string[][]>(() => arrangement.value.map((group) => [...group]));
    const answer = ref<"waiting" | "arrived" | "refused">(`waiting`);

    const groupOf = (name: string): string[] => arrangement.value.find((group) => group.includes(name)) ?? [name];

    // Kinds listed by the daemon that don't tab on their own: unopened processes and unrevealed agent/job sessions.
    const hiddenFromStrip = (tab: TerminalTab): boolean => {
        if (KINDS[tab.kind].logs) {
            return !viewedProcesses.has(tab.name);
        }
        return isWork(tab) && !revealed.has(tab.name);
    };

    // Drops a revealed session's reveal once it finishes, unless it's the active tab or not yet on the strip (spares an
    // unseen reveal); says whether any went.
    const retireFinished = (tabs: TerminalTab[]): boolean => {
        const onStrip = new Set(order.value.map((tab) => tab.name));
        const done = tabs.filter((tab) => isWork(tab) && !tab.running && onStrip.has(tab.name) && tab.name !== activeName.value);
        return done.map((tab) => revealed.delete(tab.name)).includes(true);
    };

    // Derive sessions from the full tab so a cache hit cannot ignore the daemon's pane kind (a process's is a log view).
    const sessionOf = (tab: TerminalTab, cwd?: string): TerminalSession => {
        const cached = cache.value.get(tab.name);
        if (cached !== undefined) {
            // Sessions outlive the instance that created them; rebind so this instance's list gets the exit and the keys.
            cached.onExit = endSession;
            cached.onTyped = typed;
            return cached;
        }
        const session = createTerminalSession(tab.name, endSession, KINDS[tab.kind].logs, container, cwd, source.door?.(tab));
        session.onTyped = typed;
        cache.value.set(tab.name, session);
        return session;
    };

    // Mounts `name`'s whole group into the container side by side and focuses it; a focusin on any cell retargets input
    // and the strip highlight without remounting. Under a finger focus is the keyboard coming up over half the screen:
    // it stays up where it was, and only `typing`, a terminal just opened to type in, raises it.
    const mount = (name: string | undefined, typing = false): void => {
        if (name === undefined || container === undefined || !order.value.some((tab) => tab.name === name)) {
            return;
        }
        const listed = new Map(order.value.map((tab) => [tab.name, tab]));
        const focuses = typing || !useDevice().coarse.value || container.contains(container.ownerDocument.activeElement);
        // A phone has no room for two side by side: a split made on one before stands as terminals of their own.
        const group = onPhone() ? [name] : groupOf(name).filter((member) => listed.has(member));
        for (const mounted of mountedNames) {
            const session = cache.value.get(mounted);
            if (session !== undefined) {
                parkTerminalSession(session);
            }
        }
        container.replaceChildren();
        container.classList.toggle(`term-split`, group.length > 1);
        for (const member of group) {
            const tab = listed.get(member);
            if (tab === undefined) {
                continue;
            }
            const cell = document.createElement(`div`);
            cell.className = `term-cell`;
            // Which session this pane is, for a right-click to find the terminal under the pointer in a split.
            cell.dataset[`session`] = member;
            cell.addEventListener(`focusin`, () => {
                activeName.value = member;
                storeValue(activeKey(), member);
            });
            container.append(cell);
            mountTerminalSession(sessionOf(tab), cell, focuses && member === name);
        }
        mountedNames = group;
        activeName.value = name;
        storeValue(activeKey(), name);
    };

    // Folds a landed list into the arrangement: dead names drop, empty groups collapse, new sessions get their own
    // group. Only runs on a list that actually arrived, so a failed one can't flatten a split.
    const reconcileGroups = (tabs: TerminalTab[]): void => {
        const tabbed = new Set(tabs.map((tab) => tab.name));
        const kept = arrangement.value.map((group) => group.filter((name) => tabbed.has(name))).filter((group) => group.length > 0);
        const grouped = new Set(kept.flat());
        for (const tab of tabs) {
            if (!grouped.has(tab.name)) {
                kept.push([tab.name]);
            }
        }
        arrangement.value = kept;
        persistGroups();
    };

    // A log view or a finished run that has left the strip keeps nothing here: its xterm held up to its whole scrollback
    // and its socket went on streaming into it, for as long as the page lived. Its next open replays it from the far end.
    const letHiddenGo = (listed: readonly TerminalTab[]): void => {
        const shown = new Set([...strips].flatMap((strip) => strip.value.map((tab) => tab.name)));
        for (const { name } of listed) {
            if (!shown.has(name) && name !== pending.value) {
                dropSession(name);
            }
        }
    };

    // Re-lists the surface's sessions; every tabbed one connects immediately, even hidden, so switching to it is
    // instant. `container` is checked on both sides of the await so a torn-down instance can't write stale state.
    const relist = async (): Promise<void> => {
        if (container === undefined) {
            return;
        }
        const ticket = ++asked;
        const listed = await source.list();
        if (container === undefined) {
            return;
        }
        // A stale ticket's answer; dropped since it describes a sandbox that's since moved on.
        if (ticket <= answered) {
            return;
        }
        answered = ticket;
        const kept = unclosed(listed);
        processes.value = kept.filter((tab) => KINDS[tab.kind].logs);
        revealed.forgetGone(kept, pending.value);
        // Before the filter, so a session that just finished loses its reveal in time for this same list.
        retireFinished(kept);
        const tabs = kept.filter((tab) => !hiddenFromStrip(tab));
        order.value = tabs;
        settleStops(tabs);
        // This daemon has now said what's running, so an empty strip means it, not 'still asking'.
        answer.value = `arrived`;
        reconcileGroups(tabs);
        for (const tab of tabs) {
            sessionOf(tab);
        }
        letHiddenGo(kept);
        const tabbed = new Set(tabs.map((tab) => tab.name));
        // Standing wait's other end: opens whatever was pending, via its log view if it turned out to be a process.
        if (pending.value !== undefined && kept.some((tab) => tab.name === pending.value)) {
            const arrived = pending.value;
            pending.value = undefined;
            if (processes.value.some((process) => process.name === arrived)) {
                void viewProcess(arrived);
            } else {
                mount(arrived);
            }
            return;
        }
        if (activeName.value === undefined || !tabbed.has(activeName.value)) {
            // What to open onto: prefer a still-running remembered tab, else the first live one, else any tab.
            const rememberedActive = storedValue(activeKey());
            const live = tabs.find((tab) => tab.running);
            const restorable = tabs.find((tab) => tab.name === rememberedActive && tab.running);
            mount((restorable ?? live ?? tabs[0])?.name);
        } else if (mountedNames.some((name) => !tabbed.has(name))) {
            // Focused session survived but a groupmate vanished; remount the shrunken group.
            mount(activeName.value);
        }
    };

    // Relists are ordered by when asked, not when they answer; a stale answer is discarded, not applied.
    let asked = 0;
    let answered = 0;

    // A refused list has to be asked again, since nothing else reacts to a request that failed; retries are few,
    // spaced, and stop once one succeeds or the panel closes.
    const RETRY_MS = [500, 1_500, 4_000] as const;
    let retried = 0;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    const stopRetrying = (): void => {
        clearTimeout(retryTimer);
        retryTimer = undefined;
        retried = 0;
    };
    // Every refresh's failure lands here, so this is the one place it's logged; callers only swallow the rejection.
    const retryLater = (error: unknown): void => {
        console.warn(`terminal ${storageKey}: listing sessions failed`, error);
        const wait = RETRY_MS[retried];
        if (wait === undefined && answer.value === `waiting`) {
            // Nothing more is coming; said explicitly so the panel stops promising terminals it's no longer asking for.
            answer.value = `refused`;
        }
        // Out of tries, torn down, or already waiting on one: never queue retries.
        if (wait === undefined || container === undefined || retryTimer !== undefined) {
            return;
        }
        retried += 1;
        retryTimer = setTimeout(() => {
            retryTimer = undefined;
            if (container !== undefined) {
                void refresh().catch(() => undefined);
            }
        }, wait);
    };

    const refresh = (): Promise<void> => {
        // Asked immediately so a caller here is never held up by someone else's list.
        const next = relist();
        // Watched, not awaited: the caller keeps this promise; the retry above is this instance's own concern.
        next.then(stopRetrying, retryLater);
        return next;
    };

    // A standing wait keeps no clock: the name arrives on the daemon's `terminals` push, which relists through the panel's
    // read (TerminalPanel.vue), and a frame missed while the stream was down is read again with its reconnect's hello.

    // Sandbox switch while mounted: sessions are already disposed with the scope; drop stale tab state and relist anew.
    watch(epoch, () => {
        order.value = [];
        processes.value = [];
        // New sandbox's own arrangement, so its splits return as left; no tab is drawn until its list lands.
        arrangement.value = readGroups();
        // Nothing asked of this daemon yet, ahead of the relist, so no frame can claim it has no terminals.
        answer.value = `waiting`;
        viewedProcesses.clear();
        revealed.reload();
        // The wait was for a session on the old daemon; nothing here will ever answer it.
        pending.value = undefined;
        activeName.value = undefined;
        mountedNames = [];
        // Fresh daemon, fresh tries; whatever the old one refused is spent.
        stopRetrying();
        // Every question still out is void: its answer would paint the old sandbox's sessions onto this one.
        answered = asked;
        void refresh().catch(() => undefined);
    });

    // `awaited` is the session the panel opened for, suppressing the empty-panel shell it would otherwise spawn.
    // `pending` is the same fact arriving after mount, so the create decision waits on it too.
    const attach = async (el: HTMLElement, awaited?: string, cwd?: string): Promise<boolean> => {
        container = el;
        strips.add(order);
        // A refused first list isn't this call's to throw; it's already `answer`/`retryLater`'s to report.
        let listed = true;
        await refresh().catch(() => {
            listed = false;
        });
        // Torn down or re-attached mid-list, or the list never landed: don't spawn an unverified empty-panel shell.
        if (container !== el || !listed) {
            return false;
        }
        if (order.value.length === 0 && awaited === undefined && pending.value === undefined && source.create !== undefined) {
            newTab(cwd);
            return true;
        }
        return false;
    };

    // Removes mounted hosts from the DOM without touching any session; sockets and scrollback stay alive. Dropping
    // `container` retires this instance, so every async path re-checks it first.
    const detach = (): void => {
        for (const mounted of mountedNames) {
            const session = cache.value.get(mounted);
            if (session !== undefined) {
                parkTerminalSession(session);
            }
        }
        mountedNames = [];
        container = undefined;
        strips.delete(order);
        // Nobody is left to show the answer to.
        stopRetrying();
    };

    // A session ended (tab close or the daemon's exit frame): dispose it, drop the tab, and focus a neighbour or hand
    // off to onEmpty. A close that can be taken back keeps what the source holds of it (a computer's tab, a runner's).
    const endSession = (name: string, closing = false): void => {
        viewedProcesses.delete(name);
        revealed.delete(name);
        // Waiting on the session that just ended is waiting for nothing.
        if (pending.value === name) {
            pending.value = undefined;
        }
        // This name is spent either way; a lingering claim would keep it in the shared list and the rail's count.
        dropPendingTerminal(name);
        if (!closing) {
            source.ended?.(name);
        }
        dropSession(name);
        const group = arrangement.value.find((members) => members.includes(name));
        arrangement.value = arrangement.value.map((members) => members.filter((member) => member !== name)).filter((members) => members.length > 0);
        persistGroups();
        const remaining = order.value.filter((tab) => tab.name !== name);
        order.value = remaining;
        // An empty strip retires the panel however the last tab went, ahead of deciding what needs remounting.
        if (remaining.length === 0) {
            mountedNames = [];
            activeName.value = undefined;
            onEmpty();
            return;
        }
        if (!mountedNames.includes(name)) {
            return;
        }
        mountedNames = mountedNames.filter((member) => member !== name);
        if (activeName.value === name || activeName.value === undefined) {
            activeName.value = undefined;
            const survivor = group?.find((member) => remaining.some((tab) => tab.name === member));
            mount(survivor ?? remaining[0]?.name);
            return;
        }
        // A non-focused split member died; remount the shrunken group around the still-focused session.
        mount(activeName.value);
    };

    // Opens a background process's read-only log view as a tab and focuses it.
    const viewProcess = async (name: string): Promise<void> => {
        viewedProcesses.add(name);
        await refresh();
        mount(name);
    };

    const focus = async (name: string): Promise<void> => {
        if (!order.value.some((tab) => tab.name === name)) {
            // Focusing is the explicit open that reveals a hidden work terminal, recorded before the relist reads it.
            revealed.add(name);
            // Standing wait: refresh mounts the name once it's listed, driven by the daemon's push frame, not a timer.
            pending.value = name;
            await refreshTerminals();
            await refresh();
            return;
        }
        // A background-process session never tabs directly; route it through its read-only log view.
        if (processes.value.some((process) => process.name === name)) {
            await viewProcess(name);
            return;
        }
        mount(name);
    };

    // Relists so a newly-appeared session shows up as a tab without mounting it; refresh() keeps the active tab.
    const surface = async (): Promise<void> => {
        await refresh();
    };

    // Switching away lets a finished work terminal's reveal go, since it was held only for being on screen; relists
    // only if that changed anything.
    const switchTab = (name: string): void => {
        mount(name);
        if (retireFinished(order.value)) {
            void refresh().catch(() => undefined);
        }
    };

    // What the person typed into a tab: a Ctrl+C reaching a busy one starts its stop (panel/terminalStops.ts).
    const typed = (name: string, data: string): void => noteTyped(order.value.find((tab) => tab.name === name), data);

    // Routes programmatic input through xterm's own input handler, reusing the socket wiring a keystroke uses.
    const sendInput = (data: string): void => {
        const name = activeName.value;
        const session = name === undefined ? undefined : cache.value.get(name);
        if (session !== undefined) {
            session.term.input(data, true);
        }
    };

    // Merges the named sessions into one split group at the first involved group's strip position; callers pass names
    // in strip order.
    const joinTabs = (names: string[]): void => {
        if (names.length < 2) {
            return;
        }
        const joining = new Set(names);
        const next: string[][] = [];
        let placed = false;
        for (const group of arrangement.value) {
            const kept = group.filter((member) => !joining.has(member));
            if (kept.length < group.length && !placed) {
                next.push([...names]);
                placed = true;
            }
            if (kept.length > 0) {
                next.push(kept);
            }
        }
        if (!placed) {
            return;
        }
        arrangement.value = next;
        persistGroups();
        mount(activeName.value !== undefined && joining.has(activeName.value) ? activeName.value : names[0]);
    };

    // Moves one session out of its split group into its own tab, right after the group it left.
    const unsplit = (name: string): void => {
        const index = arrangement.value.findIndex((group) => group.includes(name) && group.length > 1);
        if (index === -1) {
            return;
        }
        const next = arrangement.value.map((group, at) => (at === index ? group.filter((member) => member !== name) : group));
        next.splice(index + 1, 0, [name]);
        arrangement.value = next;
        persistGroups();
        mount(name);
    };

    if (source.create === undefined || source.kill === undefined) {
        return {
            order,
            groups,
            answer,
            remembered,
            processes,
            activeName,
            pending,
            attach,
            detach,
            refresh,
            focus,
            surface,
            viewProcess,
            switchTab,
            sendInput,
            joinTabs,
            unsplit,
        };
    }
    const create = source.create;
    const kill = source.kill;
    // Claims a session before the daemon lists it (creation runs `tmux new-session -A` asynchronously); the claim
    // counts on the rail and survives relists until endSession or the first list names it.
    const claim = (name: string, cwd?: string): TerminalTab => {
        const tab = { name, kind: `shell` as const, running: true, activityAt: Date.now() };
        addPendingTerminal(tab);
        sessionOf(tab, cwd);
        return tab;
    };
    // Opens a fresh tab and switches to it.
    const newTab = (cwd?: string): void => {
        const tab = claim(create(), cwd);
        order.value = [...order.value, tab];
        arrangement.value = [...arrangement.value, [tab.name]];
        persistGroups();
        mount(tab.name, true);
    };
    // Splits the pane: opens a fresh shell inside `name`'s group, right after it, and focuses it.
    const splitTab = (name: string): void => {
        const tab = claim(create());
        order.value = [...order.value, tab];
        const grouped = arrangement.value.some((group) => group.includes(name));
        arrangement.value = grouped
            ? arrangement.value.map((group) => {
                  const at = group.indexOf(name);
                  return at === -1 ? group : group.toSpliced(at + 1, 0, tab.name);
              })
            : [...arrangement.value, [name, tab.name]];
        persistGroups();
        mount(tab.name, true);
    };
    // Closes with Undo and Force quit; a process's log view only hides, since stopping it is the popover's job.
    const ends = tabEnds({ source: { ...source, kill }, endSession, refresh, viewing: viewedProcesses, sessionOf: terminalSessionOf });
    // Restarts the active shell: kills its session and opens a fresh one in its place, same group and slot.
    const restart = (): void => {
        const name = activeName.value;
        if (name === undefined) {
            return;
        }
        void kill(name);
        dropSession(name);
        const tab = claim(create());
        order.value = [...order.value.filter((entry) => entry.name !== name), tab];
        arrangement.value = arrangement.value.map((group) => group.map((member) => (member === name ? tab.name : member)));
        persistGroups();
        activeName.value = undefined;
        mount(tab.name, true);
    };
    return {
        order,
        groups,
        answer,
        remembered,
        processes,
        activeName,
        pending,
        attach,
        detach,
        refresh,
        focus,
        surface,
        viewProcess,
        switchTab,
        sendInput,
        joinTabs,
        unsplit,
        newTab,
        splitTab,
        ...ends,
        restart,
    };
};
