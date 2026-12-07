import { sandboxRef } from "@intentic/extension-api";
import { formatFixed } from "@intentic/ui/format";
import { t } from "@intentic/ui/i18n";
import type { TerminalTab } from "../useTerminal";
import { hasWork } from "./closePlan";

// AFTER CTRL+C, UNTIL THE PROGRAM HAS LET GO. A Ctrl+C typed into a busy tab marks it stopping, so its pill says so
// rather than looking as busy as before; a few seconds on, or at a second Ctrl+C, it offers Force quit (JetBrains' Stop,
// then Kill Process). When the tab is back at its prompt the pill says how it ended and how long it took, briefly, so the
// reader knows they are free. Nothing here reaches the daemon: the bytes go to the program unchanged, and this is only
// what this browser saw leave and what the session list said after.

// How long a stop runs before Force quit is offered without a second Ctrl+C.
export const FORCE_AFTER_MS = 3_000;
// How long the pill says how a stop ended.
export const RECEIPT_MS = 4_000;

export type Stop =
    | { readonly phase: `stopping`; readonly since: number; readonly presses: number; readonly forcedAt?: number }
    | { readonly phase: `stopped`; readonly forced: boolean; readonly tookMs: number; readonly at: number }
    | { readonly phase: `exited`; readonly code: number; readonly at: number };

// What a pill draws for a stop at a given moment.
export type StopView =
    | { readonly kind: `stopping`; readonly seconds: number; readonly offersForce: boolean }
    | { readonly kind: `stopped` | `forced`; readonly seconds: number }
    | { readonly kind: `exited`; readonly code: number };

type StopFacts = Pick<TerminalTab, `command` | `running` | `exitCode`>;

// Bracketed paste's opening mark: pasted text is text, whatever control bytes it carries.
const PASTE_START = `\u001b[200~`;

/** Whether bytes typed into a pane interrupt it: a Ctrl+C (ETX) anywhere in them, unless they are a bracketed paste. */
export const interrupts = (data: string): boolean => data.includes(`\u0003`) && !data.startsWith(PASTE_START);

/** A Ctrl+C reaching a busy tab: stopping from the first press, the later ones counted. */
export const pressed = (stop: Stop | undefined, now: number): Stop =>
    stop?.phase === `stopping` ? { ...stop, presses: stop.presses + 1 } : { phase: `stopping`, since: now, presses: 1 };

/** Force quit sent: the stop's receipt will say so. Anything but a stop under way is left as it is. */
export const forced = (stop: Stop | undefined, now: number): Stop | undefined => (stop?.phase === `stopping` ? { ...stop, forcedAt: now } : stop);

/**
 * A relist's word on a tab's stop: gone with its session, still stopping while it still runs something, at its prompt
 * (stopped, or force quit), or ended in its own right when its pane died with a code. A receipt stands until it retires.
 */
export const settled = (stop: Stop | undefined, tab: StopFacts | undefined, now: number): Stop | undefined => {
    if (stop === undefined || tab === undefined) {
        return undefined;
    }
    if (stop.phase !== `stopping` || tab.command !== undefined) {
        return stop;
    }
    if (!tab.running && tab.exitCode !== undefined) {
        return { phase: `exited`, code: tab.exitCode, at: now };
    }
    return { phase: `stopped`, forced: stop.forcedAt !== undefined, tookMs: now - stop.since, at: now };
};

/** What the pill shows at `now`: the running count and whether Force quit is offered, then the receipt until it retires. */
export const stopView = (stop: Stop | undefined, now: number): StopView | undefined => {
    if (stop === undefined) {
        return undefined;
    }
    if (stop.phase === `stopping`) {
        const elapsed = Math.max(0, now - stop.since);
        return { kind: `stopping`, seconds: Math.floor(elapsed / 1000), offersForce: stop.presses > 1 || elapsed >= FORCE_AFTER_MS };
    }
    if (now - stop.at >= RECEIPT_MS) {
        return undefined;
    }
    return stop.phase === `exited` ? { kind: `exited`, code: stop.code } : { kind: stop.forced ? `forced` : `stopped`, seconds: stop.tookMs / 1000 };
};

/** What the pill says for a stop: the running count, then how it ended (seconds to a tenth, in the reader's numbers). */
export const stopWords = (view: StopView): string => {
    if (view.kind === `exited`) {
        return t(`terminal.terminalStops.exited`, { code: view.code });
    }
    if (view.kind === `stopping`) {
        return t(`terminal.terminalStops.stopping`, { seconds: view.seconds });
    }
    const seconds = formatFixed(view.seconds, 1);
    return view.kind === `forced` ? t(`terminal.terminalStops.forced`, { seconds }) : t(`terminal.terminalStops.stopped`, { seconds });
};

// Every tab's stop in the active sandbox, kept across panel instances (docked, or in a window of its own).
const stops = sandboxRef<Readonly<Record<string, Stop>>>(() => ({}));

/** The stops as they stand, read reactively. */
export const terminalStops = (): Readonly<Record<string, Stop>> => stops.value;

const put = (name: string, stop: Stop | undefined): void => {
    if (stops.value[name] === stop) {
        return;
    }
    const { [name]: _gone, ...rest } = stops.value;
    stops.value = stop === undefined ? rest : { ...rest, [name]: stop };
    // A receipt retires itself, unless something has replaced it meanwhile (a fresh Ctrl+C on a new command).
    if (stop !== undefined && stop.phase !== `stopping`) {
        setTimeout(() => {
            if (stops.value[name] === stop) {
                put(name, undefined);
            }
        }, RECEIPT_MS);
    }
};

/**
 * Whether bytes are the person typing on after a Ctrl+C: text, Enter or Backspace, no escape sequence among them (so not
 * an arrow, a mouse or focus report, nor the terminal's own answer to a query). A program that took the Ctrl+C and kept
 * the terminal (a REPL clearing its line, an editor, an agent's TUI) is being typed into again, and was never stopping.
 */
const typesOn = (data: string): boolean => data !== `` && !data.includes(`\u001b`) && !data.includes(`\u0003`);

/** What the person typed into a tab: a Ctrl+C while it runs something starts or counts its stop; typing on withdraws it. */
export const noteTyped = (tab: TerminalTab | undefined, data: string, now = Date.now()): void => {
    if (tab === undefined) {
        return;
    }
    if (hasWork(tab) && interrupts(data)) {
        put(tab.name, pressed(stops.value[tab.name], now));
        return;
    }
    if (stops.value[tab.name]?.phase === `stopping` && typesOn(data)) {
        put(tab.name, undefined);
    }
};

/** Force quit was sent to a tab. */
export const noteForceQuit = (name: string, now = Date.now()): void => {
    put(name, forced(stops.value[name], now));
};

/** A relist landed: each stop learns whether its tab is still busy, idle, ended, or gone. */
export const settleStops = (tabs: readonly TerminalTab[], now = Date.now()): void => {
    const byName = new Map(tabs.map((tab) => [tab.name, tab]));
    for (const [name, stop] of Object.entries(stops.value)) {
        put(name, settled(stop, byName.get(name), now));
    }
};

/** A tab's session ended or was closed: nothing is left to say about its stop. */
export const dropStop = (name: string): void => {
    put(name, undefined);
};
