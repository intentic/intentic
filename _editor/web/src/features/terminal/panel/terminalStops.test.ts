import type { TerminalTab } from "../useTerminal";
import {
    dropStop,
    FORCE_AFTER_MS,
    forced,
    interrupts,
    noteForceQuit,
    noteTyped,
    pressed,
    RECEIPT_MS,
    settled,
    settleStops,
    type Stop,
    stopView,
    type StopView,
    stopWords,
    terminalStops,
} from "./terminalStops";

// Pins what a pill says after Ctrl+C: stopping from the first press on a busy tab, Force quit offered after a few seconds
// or at a second press, and on the way back to the prompt a brief receipt of how it ended and how long it took.

const shell = (over: Partial<TerminalTab> = {}): TerminalTab => ({ name: `web-1`, kind: `shell`, running: true, activityAt: 0, ...over });
const cargo = shell({ command: `cargo` });

describe(`telling a Ctrl+C in what was typed`, () => {
    it.each<[string, string, boolean]>([
        [`a lone Ctrl+C`, `\u0003`, true],
        [`one among other keys`, `ab\u0003`, true],
        [`a plain c`, `c`, false],
        [`one inside a bracketed paste`, `\u001b[200~a\u0003b\u001b[201~`, false],
    ])(`%s`, (_, data, interrupting) => {
        expect(interrupts(data)).toBe(interrupting);
    });
});

describe(`a stop's course`, () => {
    it(`starts at the first press and counts the rest, keeping its start`, () => {
        const first = pressed(undefined, 1_000);
        expect(first).toEqual({ phase: `stopping`, since: 1_000, presses: 1 });
        expect(pressed(first, 2_000)).toEqual({ phase: `stopping`, since: 1_000, presses: 2 });
    });

    it(`offers Force quit after a few seconds, or at once on a second press`, () => {
        const stop = pressed(undefined, 0);
        expect(stopView(stop, FORCE_AFTER_MS - 1)).toEqual({ kind: `stopping`, seconds: 2, offersForce: false });
        expect(stopView(stop, FORCE_AFTER_MS)).toEqual({ kind: `stopping`, seconds: 3, offersForce: true });
        expect(stopView(pressed(stop, 500), 500)).toEqual({ kind: `stopping`, seconds: 0, offersForce: true });
    });

    it(`stays stopping while the tab still runs something`, () => {
        const stop = pressed(undefined, 0);
        expect(settled(stop, cargo, 5_000)).toBe(stop);
    });

    it(`says how long it took once the tab is back at its prompt, and that it was forced when it was`, () => {
        const stop = pressed(undefined, 1_000);
        expect(settled(stop, shell(), 5_200)).toEqual({ phase: `stopped`, forced: false, tookMs: 4_200, at: 5_200 });
        expect(stopView(settled(stop, shell(), 5_200), 5_200)).toEqual({ kind: `stopped`, seconds: 4.2 });
        const force = forced(stop, 4_000);
        expect(stopView(settled(force, shell(), 7_100), 7_100)).toEqual({ kind: `forced`, seconds: 6.1 });
    });

    it(`says the exit code when the pane itself ended with one`, () => {
        const stop = pressed(undefined, 0);
        expect(stopView(settled(stop, shell({ running: false, exitCode: 130 }), 900), 900)).toEqual({ kind: `exited`, code: 130 });
    });

    it(`drops the receipt after a few seconds, and everything once the session is gone`, () => {
        const done: Stop = { phase: `stopped`, forced: false, tookMs: 1_000, at: 0 };
        expect(stopView(done, RECEIPT_MS - 1)).toEqual({ kind: `stopped`, seconds: 1 });
        expect(stopView(done, RECEIPT_MS)).toBeUndefined();
        expect(settled(pressed(undefined, 0), undefined, 0)).toBeUndefined();
        expect(settled(done, undefined, 0)).toBeUndefined();
    });

    it(`leaves a finished stop alone when Force quit comes late`, () => {
        const done: Stop = { phase: `stopped`, forced: false, tookMs: 1_000, at: 0 };
        expect(forced(done, 10)).toBe(done);
        expect(forced(undefined, 10)).toBeUndefined();
    });
});

it(`says each state in the pill's words`, () => {
    const views: StopView[] = [
        { kind: `stopping`, seconds: 2, offersForce: false },
        { kind: `stopped`, seconds: 4.2 },
        { kind: `forced`, seconds: 6 },
        { kind: `exited`, code: 130 },
    ];
    expect(views.map(stopWords)).toEqual([`Stopping… 2s`, `Stopped · 4.2s`, `Force quit · 6.0s`, `Exited 130`]);
});

describe(`the browser's stops`, () => {
    afterEach(() => dropStop(`web-1`));

    it(`marks only a busy tab stopping, and settles it from the next list`, () => {
        noteTyped(shell(), `\u0003`, 0);
        expect(terminalStops()[`web-1`]).toBeUndefined();
        noteTyped(cargo, `ls`, 0);
        expect(terminalStops()[`web-1`]).toBeUndefined();

        noteTyped(cargo, `\u0003`, 0);
        noteForceQuit(`web-1`, 1_000);
        expect(terminalStops()[`web-1`]).toEqual({ phase: `stopping`, since: 0, presses: 1, forcedAt: 1_000 });
        settleStops([shell()], 1_500);
        expect(terminalStops()[`web-1`]).toEqual({ phase: `stopped`, forced: true, tookMs: 1_500, at: 1_500 });
        settleStops([], 1_600);
        expect(terminalStops()[`web-1`]).toBeUndefined();
    });

    // A REPL or an agent's TUI takes Ctrl+C and keeps the terminal; the person typing on says it was never stopping.
    it(`withdraws a stop when the person types on, but not for an arrow, a report or another Ctrl+C`, () => {
        noteTyped(cargo, `\u0003`, 0);
        noteTyped(cargo, `\u001b[A`, 100);
        noteTyped(cargo, `\u001b[I`, 200);
        noteTyped(cargo, `\u0003`, 300);
        expect(terminalStops()[`web-1`]).toEqual({ phase: `stopping`, since: 0, presses: 2 });
        noteTyped(cargo, `x`, 400);
        expect(terminalStops()[`web-1`]).toBeUndefined();
    });
});
