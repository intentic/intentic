import { sleep } from "@intentic/base/async";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { RunnerSyncLine } from "@intentic/sandbox-contract/protocol/doors/runner-protocol";
import { drainSync, showPull, type SyncOutcome } from "./sync-status.js";

const LINE = 'Bringing the workspace on the runner "omen" up to date';
const said = (text: string): RunnerSyncLine => ({ kind: "line", text });
const doing = (text: string): RunnerSyncLine => ({ kind: "line", text, progress: true });
const done: RunnerSyncLine = { kind: "done", ok: true };

const logOf = () => {
    const lines: string[] = [];
    return { lines, logger: { info: (fields: { line: string }) => void lines.push(fields.line) } as unknown as Parameters<typeof drainSync>[0] };
};

// Every status a pull shows, and what it came to.
const shown = async (stream: () => AsyncGenerator<RunnerSyncLine>, tickMs?: number): Promise<{ readonly texts: (string | null)[]; readonly outcome: SyncOutcome; readonly lines: string[] }> => {
    const { lines, logger } = logOf();
    const showing = showPull(logger, "omen", async () => stream(), tickMs);
    const texts: (string | null)[] = [];
    for (;;) {
        const step = await showing.next();
        if (step.done === true) {
            return { texts, outcome: step.value, lines };
        }
        const frame = step.value as Extract<AgentEvent, { kind: "agent_status" }>;
        expect([frame.kind, frame.key]).toEqual(["agent_status", "runner-pull"]);
        texts.push(frame.text);
    }
};

test("a pull shows what the runner says it is doing, and clears it when it is over; only its other lines are logged", async () => {
    const { texts, outcome, lines } = await shown(async function* () {
        yield said("root: fetching from the parent…");
        yield doing("downloading root 45%, 34.2 MB so far at 1.5 MB/s");
        yield doing("");
        yield { ...said("root: carried 2 changed files"), work: { kind: "carried", repo: "root", sha: "abc", files: 2 } } as RunnerSyncLine;
        yield done;
    });
    expect(texts).toEqual([LINE, `${LINE}: downloading root 45%, 34.2 MB so far at 1.5 MB/s`, LINE, null]);
    expect(lines).toEqual(["root: fetching from the parent…", "root: carried 2 changed files"]);
    expect(outcome).toEqual({ failure: undefined, works: [{ kind: "carried", repo: "root", sha: "abc", files: 2 }] });
});

test("one the runner says nothing of is redrawn while it lasts, and timed once it has lasted", async () => {
    const start = Date.now();
    const clock = jest.spyOn(Date, "now").mockImplementation(() => start);
    try {
        const { texts } = await shown(async function* () {
            await sleep(30);
            clock.mockImplementation(() => start + 200_000);
            await sleep(60);
            yield done;
        }, 20);
        expect(texts[1]).toBe(LINE);
        expect(texts.at(-2)).toBe(`${LINE} (3m)`);
        expect(texts.at(-1)).toBeNull();
    } finally {
        clock.mockRestore();
    }
});

test("a runner that cannot be asked fails the pull, its status cleared first", async () => {
    const { logger } = logOf();
    const showing = showPull(logger, "omen", async () => {
        throw new Error("offline");
    });
    const texts: unknown[] = [];
    await expect(
        (async () => {
            for await (const frame of showing) {
                texts.push((frame as { text: unknown }).text);
            }
        })(),
    ).rejects.toThrow("offline");
    expect(texts).toEqual([LINE, null]);
});

test("a stream that ends without its outcome is a failure, whoever reads it", async () => {
    const { logger } = logOf();
    const cut = async function* (): AsyncGenerator<RunnerSyncLine> {
        yield doing("downloading root 45%");
    };
    expect((await drainSync(logger, cut())).failure).toContain("ended without an outcome");
    expect((await shown(cut)).outcome.failure).toContain("ended without an outcome");
});
