import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { repoRoot } from "@intentic/constants/node";
import { SETTLES, waitFor } from "@intentic/testing/bun";
import { requires } from "@intentic/testing/requires";
import type { TranscriptRow } from "@intentic/sandbox-contract/events/transcript";
import { MESSAGES, RUN } from "./held-daemon.testing.js";
import { type HeldRecord, killIdentity, stillRuns } from "../../../sessions/held-files.js";

// Daemons killed with -9 over one agent that goes on: each is a process (held-daemon.testing.ts), the holder is the real
// one, and what is judged is the last daemon's rows. The whole daemon and the whole CLI are e2e/held-agents.e2e.test.ts's.

// The holder built in the checkout, or the one INTENTIC_RUN_HOLDER_BINARY names. CI's blood-check job builds it and runs
// this file in its `netd` lane (checks.yml).
const HOLDER = process.env["INTENTIC_RUN_HOLDER_BINARY"] ?? join(repoRoot(import.meta.url), "_sandbox/run-holder/dist-bin/intentic-run-holder");
const built = requires(existsSync(HOLDER), `the run holder's build at ${HOLDER} (_tools/blood/build.sh linux-x64 run_holder.main _sandbox/run-holder/dist-bin/intentic-run-holder)`, { lane: "netd" });

// Each test starts several processes that sync what they write, which a busy disk holds up for seconds.
jest.setTimeout(60_000);

let dir: string;
const daemons: ChildProcess[] = [];
let left: HeldRecord | undefined;

beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "held-run-"));
});
afterEach(async () => {
    for (const daemon of daemons.splice(0)) {
        daemon.kill("SIGKILL");
    }
    killIdentity(left?.holder);
    left = undefined;
    await rm(dir, { recursive: true, force: true });
});

const daemon = (manner: "plain" | "asks", holder: string = HOLDER): ChildProcess => {
    const child = spawn(process.execPath, ["--conditions=@intentic/src", join(import.meta.dirname, "held-daemon.testing.ts"), dir, manner], {
        stdio: ["ignore", "ignore", "inherit"],
        env: { ...process.env, INTENTIC_HELD_DIR: join(dir, "held"), INTENTIC_RUN_HOLDER_BINARY: holder },
    });
    daemons.push(child);
    return child;
};

const text = (name: string): Promise<string> => readFile(join(dir, name), "utf8").catch(() => "");
const saidSoFar = async (): Promise<number> => (await text(`held-${RUN}/out.log`)).split('"type":"assistant"').length - 1;

const end = async (child: ChildProcess, signal: "SIGKILL" | "SIGTERM" = "SIGKILL"): Promise<void> => {
    left = JSON.parse(await text(`held/${RUN}.json`)) as HeldRecord;
    const gone = once(child, "exit");
    child.kill(signal);
    await gone;
    expect(stillRuns(left.holder)).toBe(true);
};

const EVERY_MESSAGE = Array.from({ length: MESSAGES }, (_message, n) => `m${String(n)} `).join("");

const finish = (): Promise<void> => writeFile(join(dir, "finish"), "");

/** The last daemon ends by itself, with every message in its rows once, its agent asked once, and nothing left of it. */
const goesToItsEnd = async (child: ChildProcess): Promise<void> => {
    const [code] = (await once(child, "exit")) as [number | null];
    expect(code).toBe(0);
    const rows = JSON.parse(await text("rows.json")) as TranscriptRow[];
    expect(rows.map((row) => row.text)).toEqual(["go", EVERY_MESSAGE]);
    expect(await text("prompts")).toBe("x");
    // How the agent ended is passed on as it was.
    expect(await text("ended")).toBe("3");
    expect(await readdir(join(dir, "held")).catch(() => [])).toEqual([]);
    expect((await readdir(dir)).filter((name) => name.startsWith("held-") || name.startsWith("running-"))).toEqual([]);
    if (left !== undefined) {
        expect(stillRuns(left.holder)).toBe(false);
        expect(stillRuns(left.agent)).toBe(false);
    }
};

describe("an agent whose daemon is killed", () => {
    test.skipIf(!built.runs)(built.title("goes on, and each daemon after it draws what the one before had not"), async () => {
        for (const from of [4, 14, 26]) {
            const child = daemon("plain");
            await waitFor(async () => expect(await saidSoFar()).toBeGreaterThanOrEqual(from), SETTLES);
            await end(child);
        }
        await finish();
        await goesToItsEnd(daemon("plain"));
        // The last ones took it over part way, rather than drawing it all from the start.
        const taken = [...(await text("daemon.log")).matchAll(/up \{"from":(\d+)\}/gu)].map(([, at]) => Number(at));
        expect(taken).toEqual([...taken].toSorted((one, other) => one - other));
        expect(taken.at(-1)).toBeGreaterThan(0);
    });

    test.skipIf(!built.runs)(built.title("goes on where its daemon stops in order, though the SDK ends what it started then"), async () => {
        const child = daemon("plain");
        await waitFor(async () => expect(await saidSoFar()).toBeGreaterThanOrEqual(4), SETTLES);
        await end(child, "SIGTERM");
        await finish();
        await goesToItsEnd(daemon("plain"));
    });

    test.skipIf(!built.runs)(built.title("waits with its question for a daemon that asks it again, and is answered once"), async () => {
        const child = daemon("asks");
        await waitFor(async () => expect(await text("daemon.log")).toContain("asked"), SETTLES);
        await end(child);
        await finish();
        const next = daemon("asks");
        await waitFor(async () => expect((await text("daemon.log")).split("asked")).toHaveLength(3), SETTLES);
        await writeFile(join(dir, "yes"), "");
        await goesToItsEnd(next);
    });

    test.skipIf(!built.runs)(built.title("is gone on with from its logs where it ended while no daemon was there"), async () => {
        const child = daemon("plain");
        await waitFor(async () => expect(await saidSoFar()).toBeGreaterThanOrEqual(3), SETTLES);
        await end(child);
        await finish();
        await waitFor(async () => expect((await stat(join(dir, `held-${RUN}/exit`))).size).toBeGreaterThan(0), SETTLES);
        // The holder waits for a daemon; one taken away meanwhile leaves the logs alone to tell.
        killIdentity(left?.holder);
        await waitFor(() => expect(stillRuns(left?.holder)).toBe(false), SETTLES);
        await goesToItsEnd(daemon("plain"));
    });
});

test("an agent no holder starts for runs under its daemon, which says so once", async () => {
    await finish();
    await goesToItsEnd(daemon("plain", join(dir, "no-holder")));
    expect((await text("daemon.log")).match(/^warn .*no holder started/gmu)).toHaveLength(1);
});
