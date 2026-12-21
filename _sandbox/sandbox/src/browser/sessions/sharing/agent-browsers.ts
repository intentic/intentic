import { join } from "node:path";
import { untilReady, watchEntry } from "../../events/until-ready.js";
import { accountBrowserEnded, accountBrowserInUse } from "../browser-sessions.js";
import { isProfileOpen, profileHolder } from "../session-store.js";

// The agents' browsers on signed-in profiles, and how one gives its profile up. A profile opens in one Chromium at a
// time, while an agent's browser lives as long as its turn, idle or not. So an agent that asked its owner to sign in, and
// waited, kept the owner's window from ever opening; and one that handed its task to a subagent kept the account from
// that subagent, which ended the other's process to get in (both 2026-12-21).

export interface AgentBrowser {
    // Whose turn it is; undefined for a turn with no conversation.
    readonly conversationId: string | undefined;
    // How long since its agent last used it; undefined while a call runs, and until its first has been answered.
    readonly idleMs: () => number | undefined;
    // Calls `answered` after each of its calls; answers how to stop.
    readonly onAnswered: (answered: () => void) => () => void;
    // Ends it, resolving once its process is gone. `reason` completes "closed because …", which its agent is told.
    readonly end: (reason: string) => Promise<void>;
}

interface Holder {
    readonly browser: AgentBrowser;
    readonly gone: Promise<void>;
}

const holders = new Map<string, Set<Holder>>();

const holderOf = (id: string): Holder | undefined => holders.get(id)?.values().next().value;

const nameOf = (conversationId: string | undefined): string => (conversationId === undefined ? "another turn" : `conversation "${conversationId}"`);

const TAKEN_BY_OWNER = "its owner opened the account in a window of their own";

// Registers an agent's browser on a profile until the returned release is called. One that came up as somebody else took
// the profile, its owner or another agent that was a moment sooner, is ended at once.
export const holdProfile = (id: string, browser: AgentBrowser): (() => void) => {
    const sooner = holderOf(id);
    let release = (): void => undefined;
    const holder: Holder = { browser, gone: new Promise((resolve) => (release = resolve)) };
    const mine = holders.get(id) ?? new Set<Holder>();
    holders.set(id, mine.add(holder));
    if (isProfileOpen(id)) {
        void browser.end(TAKEN_BY_OWNER);
    } else if (sooner !== undefined) {
        void browser.end(`${nameOf(sooner.browser.conversationId)} opened the account a moment sooner`);
    }
    return () => {
        mine.delete(holder);
        if (mine.size === 0 && holders.get(id) === mine) {
            holders.delete(id);
        }
        release();
    };
};

// Ends every agent's browser on a profile, for its owner to open it. Called with the profile's lock held, which is what
// keeps an agent's next call from starting another.
export const endAgentBrowsers = async (id: string): Promise<void> => {
    await Promise.all([...(holders.get(id) ?? [])].map(({ browser }) => browser.end(TAKEN_BY_OWNER)));
};

export interface ClaimTiming {
    // How long a browser goes unused before another agent may have its account: what the reaper gives an idle browser when
    // memory is short (boot/reaping/browser-reaper.ts), since here too somebody is waiting for what it holds.
    readonly spareAfterMs: number;
    // How long a call waits for the account before it is told who has it. Inside the 45 s a session looks for its
    // browser (browser-sessions.ts attach), so one that comes up after a wait can still be watched.
    readonly waitMs: number;
}

const CLAIM_TIMING: ClaimTiming = { spareAfterMs: 2 * 60_000, waitMs: 40_000 };

// How long an agent's browser has gone unused, as anyone can tell; undefined while it is in use.
const unusedMs = (id: string, { conversationId, idleMs }: AgentBrowser): number | undefined => (accountBrowserInUse(id, conversationId) ? undefined : idleMs());

// How long until another agent may have a holder's profile, as it stands; 0 for now. A browser its agent closed
// (browser_close) is spare at once: its server stays up, with no Chromium and no page to lose.
const spareInMs = async (id: string, dir: string, browser: AgentBrowser, spareAfterMs: number): Promise<number> => {
    const idle = unusedMs(id, browser);
    if (idle === undefined) {
        return spareAfterMs;
    }
    return (await profileHolder(dir)) === undefined ? 0 : Math.max(0, spareAfterMs - idle);
};

const minutes = (ms: number): string => `${String(Math.round(ms / 60_000))} minutes`;

// What an agent is told of the account it could not have: who has it, when that ends, and what to do meanwhile.
const inUseBy = (id: string, browser: AgentBrowser, spareAfterMs: number): string => {
    const { conversationId } = browser;
    const idle = unusedMs(id, browser);
    const state = idle === undefined ? "It is in use right now, by a call or by a person at it" : `It was last used ${String(Math.round(idle / 1000))}s ago`;
    const ask = conversationId === undefined ? "" : `, or ask for it with \`agents message ${conversationId} '…'\` (browser_close there frees it at once)`;
    return (
        `${id}: ${nameOf(conversationId)} has this account's browser open, and an account opens in one browser at a time. ${state}. ` +
        `It is yours once it has gone unused for ${minutes(spareAfterMs)}: do something else and call again${ask}. ` +
        "Leave its processes alone: ending them loses that conversation's work."
    );
};

/**
 * Has an account's profile for a conversation about to open it: undefined once no other agent's browser is on it, else why
 * not. One its agent has stopped using is ended and its agent told; one in use is waited for, for as long as a tool call
 * can reasonably take.
 */
export const claimProfile = async (id: string, dir: string, claimant: string | undefined, { spareAfterMs, waitMs }: ClaimTiming = CLAIM_TIMING): Promise<string | undefined> => {
    const deadline = Date.now() + waitMs;
    for (let holder = holderOf(id); holder !== undefined; holder = holderOf(id)) {
        const { browser, gone } = holder;
        const spareIn = await spareInMs(id, dir, browser, spareAfterMs);
        const left = deadline - Date.now();
        if (spareIn === 0) {
            await browser.end(`${nameOf(claimant)} needed the account while it was not in use here`);
            await gone;
            await accountBrowserEnded(id, browser.conversationId);
        } else if (left <= 0) {
            return inUseBy(id, browser, spareAfterMs);
        } else {
            // Its Chromium closing removes the lock, which it does while the browser_close asking for it is still out: so
            // both are heard, the lock and the call's answer. Its turn ending settles `gone`.
            await untilReady({
                check: async () => (await spareInMs(id, dir, browser, spareAfterMs)) === 0,
                watch: (changed) => {
                    const unhook = [watchEntry(join(dir, "SingletonLock"), changed), browser.onAnswered(changed)];
                    return () => unhook.forEach((stop) => stop());
                },
                gone,
                timeoutMs: Math.min(spareIn, left),
            });
        }
    }
    return undefined;
};
