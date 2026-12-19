import { EventEmitter } from "node:events";
import pino from "pino";
import { engineServing, noteEngineServing } from "../../../engines/engine-resolve.js";
import { superviseTranslator, swapOnEngineMoves, type TranslatorCopy } from "../translator-supervisor.js";

// The proxy resolves its binary once per spawn; these pin that a pointer move reaches the running process once no turn
// is in flight, and never under one.

const OLD: TranslatorCopy = {
    id: "translator",
    version: "8.0.12",
    source: "store",
    paths: {},
    binary: "/engines/translator/versions/8.0.12/cli-proxy-api",
};
const NEW: TranslatorCopy = {
    id: "translator",
    version: "8.0.13",
    source: "store",
    paths: {},
    binary: "/engines/translator/versions/8.0.13/cli-proxy-api",
};

// A child that exits when signalled, the way the real proxy answers SIGTERM. Only what the supervisor touches is real.
class FakeChild extends EventEmitter {
    readonly stdout = null;
    readonly stderr = null;
    readonly signals: (NodeJS.Signals | number | undefined)[] = [];
    kill(signal?: NodeJS.Signals | number): boolean {
        this.signals.push(signal);
        this.emit("exit", null, signal);
        return true;
    }
}

const harness = (initial: TranslatorCopy) => {
    let selected = initial;
    let busy = false;
    const spawned: { binary: string; child: FakeChild }[] = [];
    const scheduled: number[] = [];
    const supervisor = superviseTranslator({
        resolve: async () => selected,
        spawn: async (binary) => {
            const child = new FakeChild();
            spawned.push({ binary, child });
            return child;
        },
        busy: () => busy,
        logger: pino({ level: "silent" }),
        schedule: (_fn, ms) => scheduled.push(ms),
    });
    return {
        supervisor,
        spawned,
        scheduled,
        select: (copy: TranslatorCopy) => {
            selected = copy;
        },
        setBusy: (value: boolean) => {
            busy = value;
        },
    };
};

// Lets the respawn the exit handler starts run its awaits.
const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

afterEach(() => noteEngineServing("translator", undefined));

test("a proxy whose copy is still the selected one is left running", async () => {
    const h = harness(OLD);
    await h.supervisor.start();

    expect(await h.supervisor.swapIfStale()).toBe(false);
    expect(h.spawned.map((entry) => entry.binary)).toEqual([OLD.binary]);
    expect(engineServing("translator")?.version).toBe("8.0.12");
});

test("a newly selected version replaces the running proxy at once when no turn is running", async () => {
    const h = harness(OLD);
    await h.supervisor.start();
    h.select(NEW);

    expect(await h.supervisor.swapIfStale()).toBe(true);
    await settle();

    expect(h.spawned[0]?.child.signals).toEqual(["SIGTERM"]);
    expect(h.spawned.map((entry) => entry.binary)).toEqual([OLD.binary, NEW.binary]);
    // Deliberate, so it skips the crash backoff entirely.
    expect(h.scheduled).toEqual([]);
    expect(engineServing("translator")?.version).toBe("8.0.13");
});

test("the swap waits while a turn is running, then happens once it ends", async () => {
    const h = harness(OLD);
    await h.supervisor.start();
    h.select(NEW);
    h.setBusy(true);

    expect(await h.supervisor.swapIfStale()).toBe(false);
    expect(h.spawned[0]?.child.signals).toEqual([]);
    expect(engineServing("translator")?.version).toBe("8.0.12");

    h.setBusy(false);
    expect(await h.supervisor.swapIfStale()).toBe(true);
    await settle();
    expect(h.spawned.map((entry) => entry.binary)).toEqual([OLD.binary, NEW.binary]);
});

// The owner's Update on the card, with agents always at work: waiting for an idle daemon left the card offering a version
// the store already held, and the press did nothing (2026-12-19).
test("the owner's swap goes while a turn is running, and answers once the new proxy is up", async () => {
    const h = harness(OLD);
    await h.supervisor.start();
    h.select(NEW);
    h.setBusy(true);

    expect(await h.supervisor.swapIfStale()).toBe(false);
    expect(await h.supervisor.swapNow()).toBe(true);

    expect(h.spawned[0]?.child.signals).toEqual(["SIGTERM"]);
    expect(h.spawned.map((entry) => entry.binary)).toEqual([OLD.binary, NEW.binary]);
    expect(engineServing("translator")?.version).toBe("8.0.13");
    expect(h.scheduled).toEqual([]);
    // Already on the selected copy: nothing to cut.
    expect(await h.supervisor.swapNow()).toBe(false);
    expect(h.spawned).toHaveLength(2);
});

// The swap reacts to the engine store's pointer moving and to runs settling, never to a clock (2026-12-07).
const triggered = (h: ReturnType<typeof harness>, busy: () => boolean, started: Promise<unknown> = new Promise(() => {})) => {
    const moved = new Set<() => void>();
    const settled = new Set<() => void>();
    const stop = swapOnEngineMoves(h.supervisor, {
        started,
        busy,
        enginesMoved: (heard) => {
            moved.add(heard);
            return () => moved.delete(heard);
        },
        runSettled: (heard) => {
            settled.add(heard);
            return () => settled.delete(heard);
        },
        logger: pino({ level: "silent" }),
    });
    const tell = (to: ReadonlySet<() => void>) => () => {
        for (const heard of to) {
            heard();
        }
    };
    return { stop, moveEngines: tell(moved), settleRun: tell(settled), listening: () => moved.size + settled.size };
};

test("a pointer move carries the proxy over at once, and one under a turn is carried over when a run settles idle", async () => {
    let busy = false;
    const h = harness(OLD);
    const swaps = triggered(h, () => busy);
    await h.supervisor.start();

    h.select(NEW);
    busy = true;
    h.setBusy(true);
    swaps.moveEngines();
    await settle();
    expect(h.spawned.map((entry) => entry.binary)).toEqual([OLD.binary]);

    busy = false;
    h.setBusy(false);
    swaps.settleRun();
    await settle();
    await settle();
    expect(h.spawned.map((entry) => entry.binary)).toEqual([OLD.binary, NEW.binary]);

    // Nothing owed any more: a settle reads nothing, and a new move swaps again at once.
    h.select(OLD);
    swaps.settleRun();
    await settle();
    expect(h.spawned.map((entry) => entry.binary)).toEqual([OLD.binary, NEW.binary]);
    swaps.moveEngines();
    await settle();
    await settle();
    expect(h.spawned.map((entry) => entry.binary)).toEqual([OLD.binary, NEW.binary, OLD.binary]);

    swaps.stop();
    expect(swaps.listening()).toBe(0);
});

test("a pointer moved while the first start was on its way is carried over as that start lands", async () => {
    const h = harness(OLD);
    const started = h.supervisor.start();
    // The copy was resolved before the move, and the move found no proxy running to swap.
    h.select(NEW);
    const swaps = triggered(h, () => false, started);
    await started;
    await settle();
    await settle();
    expect(h.spawned.map((entry) => entry.binary)).toEqual([OLD.binary, NEW.binary]);
    swaps.stop();
});

test("a crash still restarts on the backoff ladder", async () => {
    // The ladder draws each wait between its floor and the next rung; a draw of 0 is the floor.
    const draw = jest.spyOn(Math, "random").mockReturnValue(0);
    try {
        const h = harness(OLD);
        await h.supervisor.start();

        h.spawned[0]?.child.emit("exit", 2, null);

        expect(h.scheduled).toEqual([10_000]);
        expect(engineServing("translator")).toBeUndefined();
    } finally {
        draw.mockRestore();
    }
});
