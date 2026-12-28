import { browserWindows } from "../../state/window-registry.js";

// The browsers agents have running, each by the DevTools port its Chromium opens, which is what the window listed for it
// carries too (browser-sessions.ts). A window is how the daemon watches one; closing it ends the browser through here,
// since closing the connection the daemon watches over leaves Chromium running with its memory and its profile.

export interface AgentBrowser {
    readonly pid?: number | undefined;
    // Whose turn it is; undefined for a turn with no conversation.
    readonly conversationId: string | undefined;
    // How long since its agent last used it; undefined while a call runs, and until its first has been answered.
    readonly idleMs: () => number | undefined;
    // Calls `answered` after each of its calls; answers how to stop.
    readonly onAnswered: (answered: () => void) => () => void;
    // Ends it, resolving once its process is gone. `reason` completes "closed because …", which its agent is told.
    readonly end: (reason: string) => Promise<void>;
}

const running = new Map<number, AgentBrowser>();

// Lists a browser until the returned release is called, once its process is gone.
export const listRunning = (port: number, browser: AgentBrowser): (() => void) => {
    running.set(port, browser);
    return () => {
        if (running.get(port) === browser) {
            running.delete(port);
        }
    };
};

export const browserLeader = (port: number): number | undefined => running.get(port)?.pid;

// Ends the agent's browser on a port; undefined where none runs.
export const endRunning = (port: number, reason: string): Promise<void> | undefined => running.get(port)?.end(reason);

const restedFor = (browser: AgentBrowser, idleMs: number): boolean => (browser.idleMs() ?? -1) >= idleMs;

// Whether the browser on a port has answered its agent nothing for `idleMs`, and owes it nothing now. A port with no
// browser on it has nothing to interrupt.
export const restedOn = (port: number, idleMs: number): boolean => {
    const browser = running.get(port);
    return browser === undefined || restedFor(browser, idleMs);
};

const windowOn = (port: number): boolean => [...browserWindows.values()].some((record) => record.port === port && record.finishedAt === undefined);

// Chromium's own answer; none once its agent closed it (browser_close), which leaves its server up with no page to lose.
const chromiumOn = (port: number): Promise<boolean> =>
    fetch(`http://127.0.0.1:${String(port)}/json/version`, { signal: AbortSignal.timeout(2_000) }).then(
        (response) => response.ok,
        () => false,
    );

/**
 * Ends the browsers no window is listed for that have rested for `idleMs`, and answers how many. A conversation's window
 * is the browser it drove last, so one it turned from to another account is seen by nothing else until its turn ends
 * (58 of the 1,138 conversations that had browsed by 2026-12-21 used more than one).
 */
export const endLeftBrowsers = async (idleMs: number, reason: string): Promise<number> => {
    const left = ([port, browser]: readonly [number, AgentBrowser]): boolean => !windowOn(port) && restedFor(browser, idleMs);
    const ended = await Promise.all(
        [...running].filter(left).map(async (entry) => {
            // Asked again after the look: a call may have come back to it meanwhile.
            if (!(await chromiumOn(entry[0])) || !left(entry)) {
                return false;
            }
            await entry[1].end(reason);
            return true;
        }),
    );
    return ended.filter(Boolean).length;
};
