import type { SandboxHandlerInput, SandboxHandlerOutput } from "@intentic/sandbox-contract/protocol/procedure-types";
import { refuse } from "@intentic/contract-serve";
import { listeners } from "../board/roster";

// The terminal sessions the sandbox holds (system.terminals), the close a tab's x sends, and the history a pane has
// scrolled past. The demo's own session is the checkout agent's, where its tests ran; other stores add the sessions
// their own work starts (an apply, a dev server) through `registerTerminalSource`, and are asked first to end their own.
// The shells the panel opens are held as tmux holds them, from the first socket that names one (terminal.ts). A close
// hides a session at once and ends it only once its undo window has passed, unless it is reopened first.

type TerminalSession = SandboxHandlerOutput<`system`, `terminals`>[`sessions`][number];

interface TerminalSource {
    readonly list: () => TerminalSession[];
    readonly kill?: (name: string) => boolean;
}

const sources: TerminalSource[] = [];
export const registerTerminalSource = (list: TerminalSource[`list`], kill?: TerminalSource[`kill`]): void => {
    sources.push(kill === undefined ? { list } : { list, kill });
};

const AGENT_SESSION = `agent-checkout-stripe`;
const closed = new Set<string>();
// The panel's own shells, by name, with when each was opened.
const shells = new Map<string, number>();
// Closes waiting out their undo window, with the timer that ends each one.
const UNDO_MS = 10_000;
const closing = new Map<string, ReturnType<typeof setTimeout>>();

// Every session held, the closing ones included.
const held = (): TerminalSession[] => [
    ...(closed.has(AGENT_SESSION) ? [] : [{ name: AGENT_SESSION, label: `checkout-stripe`, kind: `agent` as const, running: true, activityAt: Date.now() }]),
    ...sources.flatMap((source) => source.list()),
    ...[...shells].map(([name, openedAt]) => ({ name, kind: `shell` as const, running: true, activityAt: openedAt })),
];

export const terminalsList = (): SandboxHandlerOutput<`system`, `terminals`> => ({ sessions: held().filter((session) => !closing.has(session.name)) });

const pushTerminals = (): void => {
    for (const listener of listeners) {
        listener({ kind: `runtimeChanged`, domains: [`terminals`] });
    }
};

/** Holds a shell the panel opened, as `tmux new-session -A` makes it for the first socket that names it. */
export const openShell = (name: string): void => {
    if (name.startsWith(`web-`) && !shells.has(name)) {
        shells.set(name, Date.now());
        pushTerminals();
    }
};

// Ends a session and whatever ran in it; false for a name nothing holds.
const end = (name: string): boolean => {
    clearTimeout(closing.get(name));
    closing.delete(name);
    if (shells.delete(name) || sources.some((source) => source.kill?.(name) === true)) {
        return true;
    }
    if (name !== AGENT_SESSION || closed.has(name)) {
        return false;
    }
    closed.add(name);
    return true;
};

const refuseUnknown = (name: string): never => refuse(`No terminal session is called ${name}.`, 404);

// Destroys the session and whatever ran in it; a name nothing holds is the daemon's 404.
export const killTerminal = ({ name }: SandboxHandlerInput<`system`, `killTerminal`>): SandboxHandlerOutput<`system`, `killTerminal`> => {
    if (!end(name)) {
        return refuseUnknown(name);
    }
    pushTerminals();
    return { ok: true };
};

// Hides the session now and ends it once the undo window has passed, unless it is reopened first.
export const closeTerminal = ({ name }: SandboxHandlerInput<`system`, `closeTerminal`>): SandboxHandlerOutput<`system`, `closeTerminal`> => {
    if (!held().some((session) => session.name === name)) {
        return refuseUnknown(name);
    }
    clearTimeout(closing.get(name));
    closing.set(
        name,
        setTimeout(() => {
            end(name);
            pushTerminals();
        }, UNDO_MS),
    );
    pushTerminals();
    return { closeAt: Date.now() + UNDO_MS };
};

export const reopenTerminal = ({ name }: SandboxHandlerInput<`system`, `reopenTerminal`>): SandboxHandlerOutput<`system`, `reopenTerminal`> => {
    const timer = closing.get(name);
    if (timer === undefined) {
        return { reopened: false };
    }
    clearTimeout(timer);
    closing.delete(name);
    pushTerminals();
    return { reopened: true };
};

// Nothing the demo's sessions run ever needs killing: each is a recording, already done or printing on its own.
export const forceQuitTerminal = ({ name }: SandboxHandlerInput<`system`, `forceQuitTerminal`>): SandboxHandlerOutput<`system`, `forceQuitTerminal`> =>
    terminalsList().sessions.some((session) => session.name === name) ? { killed: false } : refuseUnknown(name);

// What the checkout agent's pane has scrolled past: its test run, as plain text a reader can select and copy.
const AGENT_HISTORY = [
    `ada@acme-shop:/work$ pnpm -C web install --frozen-lockfile`,
    `Lockfile is up to date, resolution step is skipped`,
    `Packages: +3`,
    `+++`,
    `Done in 1.8s`,
    `ada@acme-shop:/work$ pnpm -C web test checkout`,
    ``,
    `> acme-web@0.1.0 test`,
    `> vitest run checkout`,
    ``,
    ` RUN  v3.2.4 /work/web`,
    ``,
    ` ✓ tests/checkout.spec.ts (3 tests) 214ms`,
    `   ✓ redirects to the Stripe session url`,
    `   ✓ shows the pending state while the session is created`,
    `   ✓ surfaces a failed session without navigating`,
    ``,
    ` Test Files  1 passed (1)`,
    `      Tests  3 passed (3)`,
    `   Duration  2.14s`,
    ``,
    `ada@acme-shop:/work$ `,
];

export const terminalScrollback = ({ name, lines }: SandboxHandlerInput<`system`, `terminalScrollback`>): SandboxHandlerOutput<`system`, `terminalScrollback`> => {
    if (!terminalsList().sessions.some((session) => session.name === name)) {
        return refuseUnknown(name);
    }
    const history = name === AGENT_SESSION ? AGENT_HISTORY : [`$ `];
    const kept = history.slice(-lines);
    return { name, text: kept.join(`\n`), lines: kept.length, truncated: kept.length < history.length };
};
