import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pollUntil, sleep } from "@intentic/base/async";
import type { RunnerMainLines } from "@intentic/sandbox-contract/protocol/doors/runner-protocol";
import { unstubbed } from "@intentic/testing";
import { ORPCError } from "@orpc/client";
import type { Services } from "../composition.js";
import { newRepo, sh } from "../git/git.testing.js";
import type { RefListener } from "../git/remote/ref-watch.js";
import { drainRunner, resetRunnerDrainsForTest } from "./fleet/runner-drain.js";
import { shareMainLines, tellMainLines } from "./runner-follow.js";
import type { RunnerClient } from "./runner-peer.js";

/* What a runner is told of the parent's main lines and when, off a workspace of real repositories. */

const runnerThat = (answer: (lines: RunnerMainLines) => Promise<{ ok: true }>): RunnerClient => unstubbed<RunnerClient>("runner", { followMainLines: answer } as Partial<RunnerClient>);

const listening = () => {
    const told: RunnerMainLines[] = [];
    const client = runnerThat(async (lines) => {
        told.push(lines);
        return { ok: true };
    });
    return { told, client };
};

const parentWith = async (clients: Record<string, RunnerClient | undefined>) => {
    const root = await newRepo(await mkdtemp(join(tmpdir(), "runner-follow-")));
    const engine = await newRepo(join(root, "engine"));
    const logged: { level: string; line: string }[] = [];
    const at = (level: string) => (_fields: unknown, line?: string) => void logged.push({ level, line: line ?? "" });
    const services = unstubbed<Services>("services", {
        workspace: unstubbed<Services["workspace"]>("workspace", { root }),
        agentWorktrees: unstubbed<Services["agentWorktrees"]>("agentWorktrees", { mainDir: (repo: string) => (repo === "root" ? root : join(root, repo)) }),
        runnerHub: unstubbed<Services["runnerHub"]>("runnerHub", { client: (id: string) => clients[id], connected: () => Object.keys(clients).filter((id) => clients[id] !== undefined) }),
        logger: unstubbed<Services["logger"]>("logger", { info: at("info"), warn: at("warn"), debug: at("debug") }),
    });
    const tipOf = (dir: string): Promise<string> => sh(dir, "rev-parse", "HEAD");
    const moves = async (dir: string): Promise<string> => {
        await writeFile(join(dir, "moved.md"), `${Math.random()}\n`);
        await sh(dir, "add", "moved.md");
        await sh(dir, "commit", "-q", "-m", "moved");
        return await tipOf(dir);
    };
    return { services, root, engine, logged, tipOf, moves, branch: await sh(root, "symbolic-ref", "--short", "HEAD") };
};

afterEach(() => {
    resetRunnerDrainsForTest();
});

test("a runner is told where every repository's main line is, and nothing twice over one socket", async () => {
    const { told, client } = listening();
    const clients: Record<string, RunnerClient> = { omen: client };
    const { services, root, engine, tipOf, moves, branch } = await parentWith(clients);
    await tellMainLines(services, "omen");
    await tellMainLines(services, "omen");
    expect(told).toEqual([
        {
            repos: [
                { repo: "root", dir: "", mainBranch: branch, mainTip: await tipOf(root), submodules: [] },
                { repo: "engine", dir: "engine", mainBranch: branch, mainTip: await tipOf(engine), submodules: [] },
            ],
        },
    ]);

    const tip = await moves(engine);
    await tellMainLines(services, "omen");
    expect(told).toHaveLength(2);
    expect(told[1]?.repos.find(({ repo }) => repo === "engine")?.mainTip).toBe(tip);

    // Back on a socket of its own, it may have been away or be another build.
    const back = listening();
    clients["omen"] = back.client;
    await tellMainLines(services, "omen");
    expect(back.told).toEqual([told[1] as RunnerMainLines]);
});

test("a main line that moves is told to every connected runner, a conversation's own branch to none", async () => {
    const one = listening();
    const two = listening();
    const { services, root, moves } = await parentWith({ one: one.client, two: two.client, away: undefined });
    let listener: RefListener = () => undefined;
    const onRefs = (heard: RefListener): (() => void) => {
        listener = heard;
        return () => {
            listener = () => undefined;
        };
    };
    const stop = shareMainLines(services, onRefs, 10);
    try {
        await moves(root);
        listener(["root"], ["breeze-4vhr"]);
        await sleep(60);
        expect(one.told).toEqual([]);

        listener(["root"]);
        listener(["engine"]);
        expect(await pollUntil(() => one.told.length > 0 && two.told.length > 0, { intervalMs: 10, timeoutMs: 5_000 })).toBe(true);
        await sleep(60);
        expect([one.told.length, two.told.length]).toEqual([1, 1]);
    } finally {
        stop();
    }
});

test("a runner whose update is under way is left alone, and one too old to be told costs no warning", async () => {
    const { told, client } = listening();
    const older = runnerThat(async () => {
        throw new ORPCError("NOT_FOUND");
    });
    const { services, logged } = await parentWith({ omen: client, older });
    const back = drainRunner("omen");
    await tellMainLines(services, "omen");
    expect(told).toEqual([]);
    back();
    await tellMainLines(services, "omen");
    expect(told).toHaveLength(1);

    await tellMainLines(services, "older");
    expect(logged).toEqual([{ level: "debug", line: "runners: this runner is too old to be told where the main lines are" }]);
});
