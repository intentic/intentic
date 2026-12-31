import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stubEnv, unstubAllEnvs } from "@intentic/testing/bun";
import { OPENCODE_HELD } from "../../runtimes/opencode/held/opencode-held.js";
import { type HeldRecord, identityOf, writeHeldRecord } from "../../sessions/held-files.js";
import { heldAtBoot } from "./held-agents.js";

// Which of what an earlier daemon left the boot's sweeps are told to spare.

let dir = "";
beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "held-agents-"));
    stubEnv("INTENTIC_HELD_DIR", dir);
});
afterEach(() => {
    unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
});

const HERE = identityOf(process.pid)!;
// The turn's own holder is asked whether it runs; what it names besides is spared by its number.
const SERVER = { pid: 4_194_301, startTimeTicks: 1, relay: { pid: 4_194_302, startTimeTicks: 1 } };
const record = (run: string, over: Partial<HeldRecord> = {}): HeldRecord => ({
    v: 1,
    run,
    conversationId: `c-${run}`,
    turnId: "t",
    runtime: "opencode",
    engine: "opencode 1",
    carriedCostUsd: 0,
    tokens: {},
    holder: HERE,
    agent: HERE,
    server: SERVER,
    logs: join(dir, "logs"),
    settling: false,
    taken: [],
    ...over,
});
const services = (runs: readonly string[]) =>
    ({
        logger: { warn: jest.fn() },
        adapters: { all: [{ runtime: "opencode", held: OPENCODE_HELD }] },
        turnJournal: { list: async () => runs.map((id) => ({ kind: "turn", run: { id }, sessionId: "ses_0123456789abcdefgh" })) },
    }) as never;

test("the server a cut OpenCode turn is on is spared with it, and what reaches the daemon for it", async () => {
    stubEnv("INTENTIC_REBUILT_PARTS", "held-agents,held-engines");
    await writeHeldRecord(record("cut"));
    // One over but for its record keeps nothing.
    await writeHeldRecord(record("over", { server: { pid: 4_194_300, startTimeTicks: 1 } }));
    const { pids, owners, terminals } = await heldAtBoot(services(["cut"]));
    expect([...pids].toSorted((one, other) => one - other)).toEqual([HERE.pid, SERVER.pid, SERVER.relay.pid]);
    expect([...owners]).toEqual(["c-cut"]);
    // OpenCode's terminals are named by the end of a session's id.
    expect(terminals).toEqual(["agent-abcdefgh"]);
});

test("with the engines' switch off nothing of them is spared, so what is left ends as it always did", async () => {
    stubEnv("INTENTIC_REBUILT_PARTS", "held-agents,-held-engines");
    await writeHeldRecord(record("cut"));
    expect((await heldAtBoot(services(["cut"]))).pids.size).toBe(0);
});
