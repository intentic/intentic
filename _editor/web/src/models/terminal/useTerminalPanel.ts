import { sandboxRef } from "@intentic/extension-api";
import { boolPreference } from "@intentic/ui/preference";
import { computed, ref } from "vue";
import { foldPanel } from "../../workbench/window/foldPanel";
import { useLayout } from "../../workbench/window/useLayout";
import { closeTerminal, forceQuitTerminal, killTerminal, listTerminals, reopenTerminal, UNDO_MS } from "./terminalsQuery";
import {
    closeDeviceTerminal,
    closeDeviceTerminalLater,
    deviceDoorFor,
    deviceTerminalTabs,
    forgetDeviceTerminal,
    isDeviceTab,
    keepDeviceTerminal,
} from "./deviceTerminals";
import type { TerminalTabsSource } from "../../features/terminal/useTerminal";
import { uuid } from "../../lib/uuid";
import { forgetRunnerTerminal, holdRunnerTerminal, runnerDoorFor, runnerTerminalTabs } from "./runnerTerminals";
import { isRunnerTab } from "./runnerTabNames";

// Global terminal panel: sandbox-wide tmux sessions, backed by terminalsQuery's shared list so the strip and badge
// agree. A live command's output belongs in a terminal, never a dialog or `<pre>`; a dialog only tracks state and
// offers actions. A frozen transcript record or a settled failure message is text: nothing more is coming.

// Beside them, the shells on the owner's connected computers this browser has open (deviceTerminals.ts): listed after
// the sandbox's own, dialled through their own door, and closed on their computer when their tab is. Then the sessions on
// the runners conversations run on that this browser has open (runnerTerminals.ts): closing one only forgets it, since
// the session is the runner's and its agent may still be using it.
//
// Every close can be taken back for a few seconds (features/terminal/panel/closeLedger.ts): the daemon holds a closed
// session until its own deadline, this browser holds a computer's close until UNDO_MS has passed, and a runner's tab is
// simply held again.

// A sandbox session's close, which the daemon ends at the deadline it answers.
const closeSandboxTerminal = async (name: string): Promise<number> => {
    try {
        return await closeTerminal(name);
    } catch (error) {
        // the close route ships after v1.443.0, in a release not yet tagged to name here
        // A daemon from before the close route answers 404: the × ends the session outright there, as it always did.
        console.warn(`terminal ${name}: close refused, killing it instead`, error);
        await killTerminal(name);
        return Date.now();
    }
};

export const globalTerminalSource: TerminalTabsSource = {
    list: async () => [...(await listTerminals()), ...deviceTerminalTabs(), ...runnerTerminalTabs()],
    create: () => `web-${uuid().slice(0, 8)}`,
    // Logged only: the tab's already gone from the strip, and there is no error surface beyond that; the shared list
    // puts a refused kill's row back (killTerminal).
    kill: async (name) => {
        if (isRunnerTab(name)) {
            forgetRunnerTerminal(name);
            return;
        }
        if (isDeviceTab(name)) {
            await closeDeviceTerminal(name);
            return;
        }
        try {
            await killTerminal(name);
        } catch (error) {
            console.error(`terminal ${name}: kill failed`, error);
        }
    },
    close: async (name) => {
        if (isRunnerTab(name)) {
            forgetRunnerTerminal(name);
            return Date.now() + UNDO_MS;
        }
        if (isDeviceTab(name)) {
            closeDeviceTerminalLater(name, UNDO_MS);
            return Date.now() + UNDO_MS;
        }
        return closeSandboxTerminal(name);
    },
    reopen: async (name) => {
        if (isRunnerTab(name)) {
            holdRunnerTerminal(name);
            return true;
        }
        return isDeviceTab(name) ? keepDeviceTerminal(name) : reopenTerminal(name);
    },
    // A computer's tab says it on its own socket (deviceTerminals.ts); this is the sandbox's own.
    forceQuit: forceQuitTerminal,
    door: (tab) => (tab.kind === `runner` ? runnerDoorFor(tab) : deviceDoorFor(tab)),
    // What the source lists beyond the daemon's own list, read reactively: what each computer says runs in front.
    changes: () => deviceTerminalTabs().map((tab) => `${tab.name}:${tab.command ?? ``}`),
    ended: (name) => (isRunnerTab(name) ? forgetRunnerTerminal(name) : forgetDeviceTerminal(name)),
};

// What a surface asks the panel to open, and what it may say while the tab is on its way. A flow knows what it started;
// the session name means nothing to the user.
export interface TerminalRequest {
    readonly name: string;
    // One line naming what is starting; falls back to the session's own name.
    readonly title?: string;
    // Command behind it, drawn in mono under the title.
    readonly detail?: string;
}

// Focus channel: a fresh object per request, so re-focusing the same session still triggers the panel's watch. Both
// channels name a session on one daemon, so a switch drops what they hold.
const requested = sandboxRef<TerminalRequest | undefined>(() => undefined);

// Relists the tab without opening the panel or stealing the active tab.
const surfaced = sandboxRef<{ readonly name: string } | undefined>(() => undefined);

// Counts the reader's own asks to see the terminal, for a phone, where it is a page to go to rather than a panel that
// opens (features/terminal/touch/useTerminalPresses.ts). What reveals itself is not one: nobody is taken off their page.
export const terminalPresses = ref(0);

// Mounted panel's newTab, plus a pending flag for when none is mounted; set via registerTerminalSpawn.
// A spawn asked for while no panel was mounted, with the workspace-relative directory it starts in.
export interface SpawnRequest {
    readonly cwd?: string;
}

let liveNewTab: ((cwd?: string) => void) | undefined;
let pendingSpawn: SpawnRequest | undefined;
export const registerTerminalSpawn = (newTab: (cwd?: string) => void): (() => void) => {
    liveNewTab = newTab;
    return () => {
        if (liveNewTab === newTab) {
            liveNewTab = undefined;
        }
    };
};
// One-shot read of a spawn that arrived while unmounted, consumed by the panel's onMounted.
export const consumeSpawnRequest = (): SpawnRequest | undefined => {
    const pending = pendingSpawn;
    pendingSpawn = undefined;
    return pending;
};

// A request is spent once the panel consumes it, so a later mount doesn't replay a stale one. Called by the panel as it
// reads the request.
export const clearTerminalRequest = (): void => {
    requested.value = undefined;
};

/**
 * Folded into its bookmark on the window's bottom edge (features/terminal/panel/TerminalBookmark.vue), as the side chat folds
 * into its own on the right: the reader's own choice, made by dragging the panel's top edge past half its floor, and
 * kept like its height. The panel stays mounted at its height, out of sight under the page, so its shells are never
 * resized and it comes back as it was left. Only the docked panel tucks: a panel in a window of its own clears it
 * (TerminalPanel.vue), since that window is the terminal.
 */
export const terminalTucked = boolPreference(`ui-terminal-tucked`, false);
export const setTerminalTucked = (tucked: boolean): void => {
    terminalTucked.value = tucked;
};

export function useTerminalPanel() {
    const layout = useLayout();
    const tucked = computed(() => terminalTucked.value);
    // Open and on screen: not folded into its bookmark. What a press that says "show me the terminal" reads.
    const shown = computed(() => layout.terminalOpen.value && !tucked.value);
    // Every ask to see the terminal brings it out of its bookmark too.
    const setOpen = (open: boolean): void => {
        if (open) {
            setTerminalTucked(false);
            terminalPresses.value += 1;
        }
        layout.setTerminalOpen(open);
    };
    // Tucked, the rail tile and Ctrl+` bring it out rather than putting it further away.
    const toggle = (): void => foldPanel(`terminal`, () => setOpen(!shown.value));
    // Its own ✕, or the bookmark it is folded into.
    const close = (): void => foldPanel(`terminal`, () => setOpen(false));
    // A terminal that shows by itself (a run that failed): on a desktop as if asked for, on a phone only when next there.
    const reveal = (name: string, about?: Omit<TerminalRequest, `name`>): void => {
        // A runner's session is listed only while this browser holds it, so it is held before the panel looks for it.
        holdRunnerTerminal(name);
        // Sets `requested` before opening so an already-mounting panel observes the transition.
        requested.value = { name, ...about };
        setTerminalTucked(false);
        layout.setTerminalOpen(true);
    };
    const openFocused = (name: string, about?: Omit<TerminalRequest, `name`>): void => {
        reveal(name, about);
        terminalPresses.value += 1;
    };
    // Never opens the panel: a closed one lists the session on its next open, an open one relists in place.
    const surface = (name: string): void => {
        surfaced.value = { name };
    };
    // Opens a new shell tab from anywhere: straight into a mounted panel, else flags the spawn for the panel that
    // setOpen brings up. `cwd` is workspace-relative; absent starts at the workspace root.
    const spawnShell = (cwd?: string): void => {
        setOpen(true);
        if (liveNewTab !== undefined) {
            liveNewTab(cwd);
            return;
        }
        pendingSpawn = cwd === undefined ? {} : { cwd };
    };
    return {
        open: layout.terminalOpen,
        shown,
        tucked,
        setOpen,
        toggle,
        close,
        requested,
        surfaced,
        openFocused,
        reveal,
        surface,
        spawnShell,
    };
}
