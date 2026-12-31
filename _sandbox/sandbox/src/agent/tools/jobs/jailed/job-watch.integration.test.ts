import { rename, symlink } from "node:fs/promises";
import { join } from "node:path";
import { memoryFleet } from "../../../../conversations/registry/agents-registry.testing.js";
import type { IsolationAnchor } from "../../../../conversations/worktrees/isolation.js";
import { opt } from "../../../../opt.js";
import { checkOptions } from "../../../verification/watch-record.js";
import { watchCheck } from "../../../verification/watch-check.js";
import { completionCheck, jobNote } from "../background-adoption.js";
import { type BackgroundJob, jobFinished, jobStatusPath } from "../background-jobs.js";
import { openJobNow } from "../background-jobs.testing.js";
import { jobJailOf } from "./jail.js";
import { alive, hiddenFile, jailRuns, type JailWorld, jailWorld, until } from "./jail-world.testing.js";
import { mkfifoSync } from "./mkfifo.testing.js";

// A background command in a jail and the watch its end wakes the conversation by: the daemon's own reading of the job's
// files, since a jail of the check's own shows no other jail's temp dir.

let world: JailWorld;
beforeEach(async () => {
    if (jailRuns.runs) {
        world = await jailWorld();
    }
});
afterEach(async () => {
    if (jailRuns.runs) {
        await world.dispose();
    }
});

const actors = memoryFleet().conversations;
const jobIn = (anchor: IsolationAnchor, command: string): BackgroundJob => {
    const jail = jobJailOf(anchor, []);
    const seed = { conversationId: "conv-jailed-watch", profile: {}, conversations: actors, ...opt("tmp", anchor.sandbox?.tmp), ...opt("jail", jail) };
    const job = openJobNow(seed, { command, session: "agent-jailed-watch" });
    if (job === undefined) {
        throw new Error("the job dir could not be minted");
    }
    return job;
};
// The check as the watch engine asks it, while the conversation's turns run in the jail.
const checked = (job: BackgroundJob) =>
    watchCheck(world.isolation, { wanted: async () => true, root: world.root, gits: world.gits })(
        completionCheck(job),
        checkOptions({ conversationId: job.conversationId, command: completionCheck(job), note: jobNote(job), cwd: job.dir, env: {}, signalPath: jobStatusPath(job), profile: {} }),
    );

test.skipIf(!jailRuns.runs)(jailRuns.title("a command that finishes in a jail is seen finished by its watch, with its code and what it printed"), async () => {
    const anchor = await world.jail();
    const job = jobIn(anchor, "echo built; until [ -e go ]; do sleep 0.1; done; exit 3");
    await world.run(anchor, job);
    expect(await checked(job)).toEqual({ exitCode: 1, output: "" });
    world.inside(anchor, "touch go");
    expect(await until(() => jobFinished(job), 20_000)).toBe(true);
    expect(await checked(job)).toEqual({ exitCode: 0, output: "exit 3\nbuilt" });
});

test.skipIf(!jailRuns.runs)(jailRuns.title("a jail whose turn is over keeps a finished job's files until its watch has read them"), async () => {
    const anchor = await world.jail();
    const job = jobIn(anchor, "echo built");
    await world.run(anchor, job);
    expect(await until(() => jobFinished(job), 20_000)).toBe(true);
    // The turn's ending lets go of the jail before it arms the wakes (stream-agent.ts, turn-close.ts).
    anchor.dispose();
    expect(await until(() => !alive(anchor.pid), 30_000)).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(await checked(job)).toEqual({ exitCode: 0, output: "exit 0\nbuilt" });
});

test("a job whose dir is gone is a broken check, not one still waiting", async () => {
    const options = { conversationId: "conv-jailed-watch", command: "true", note: "", cwd: "/tmp/intentic-run-job-gone", env: {}, signalPath: "/tmp/intentic-run-job-gone/status", profile: {} };
    const check = watchCheck({ planFor: async () => { throw new Error("no jail is built for a job's own files"); }, available: async () => true, sandboxAvailable: async () => true }, { wanted: async () => true, root: "/", gits: "/" });
    expect(await check("true", checkOptions(options))).toEqual({ exitCode: undefined, output: "", broken: expect.stringContaining("is gone") });
});

// Every file there is the agent's to plant: none may stop the daemon, or have it read a file the jail does not hold.
test.skipIf(!jailRuns.runs)(jailRuns.title("nothing planted in a job's dir hangs the daemon or shows the agent a file outside its jail"), async () => {
    const anchor = await world.jail();
    const tmp = anchor.sandbox?.tmp ?? "";
    const secret = await hiddenFile(world, "another conversation's words\n");

    const linked = jobIn(anchor, "true");
    await symlink(secret, join(linked.dir, "status"));
    expect((await checked(linked)).output).toBe("");
    expect(jobFinished(linked)).toBe(false);

    const piped = jobIn(anchor, "true");
    mkfifoSync(join(piped.dir, "status"));
    expect((await checked(piped)).exitCode).not.toBe(0);

    const output = jobIn(anchor, "true");
    world.inside(anchor, `echo 0 > ${join(output.dir, "status")}; ln -sf ${secret} ${join(output.dir, "out")}; mkfifo ${join(output.dir, "stop-reason")}`);
    expect(await checked(output)).toEqual({ exitCode: 0, output: "exit 0" });

    // The whole temp dir swapped for a link: to another conversation's job dirs, say.
    const neighbour = await world.jail();
    const theirs = jobIn(neighbour, "true");
    world.inside(neighbour, `echo 0 > ${join(theirs.dir, "status")}; echo theirs > ${join(theirs.dir, "out")}`);
    await rename(tmp, `${tmp}-aside`);
    await symlink(neighbour.sandbox?.tmp ?? "", tmp);
    const pretended: BackgroundJob = { ...theirs, dir: join(tmp, theirs.dir.split("/").at(-1) ?? "") };
    expect((await checked(pretended)).output).not.toContain("theirs");
    expect((await checked(pretended)).exitCode).not.toBe(0);
});
