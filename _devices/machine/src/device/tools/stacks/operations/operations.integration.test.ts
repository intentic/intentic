import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { StackOperationAsk } from "@intentic/sandbox-contract/schemas/device-stacks";
import { grantWith } from "../../../device-testing.js";
import { ScopeError } from "../../../policy.js";
import { deployStack } from "../deploy.js";
import { DEPLOY_RECORD } from "../stack-folder.js";
import { envDigestOf } from "../stack-state.js";
import { stacksRoot } from "../stacks.js";
import { begin, ended, fakeAgent, type FakeAgentOptions, fakeClock, fakeEngine, folderAsIs, GRANTED, NEW, OLD, pushed, SANDBOX } from "./operations-testing.js";

// What an operation handed over whole promises besides surviving a stop (operation-stops.integration.test.ts): it runs once
// however often it is begun, one at a time for a stack, says how it ended until that is collected, and keeps its hands off
// what is not its own.

const WEB = "ghcr.io/me/web:main";
const files = (conf: string) => ({ "compose.yaml": JSON.stringify({ services: { web: { image: WEB } } }), "app.conf": conf });
const HEALTH = { http: [], timeoutSeconds: 30 };

let stacks = 0;
const computer = () => {
    stacks += 1;
    const stack = `desk-${stacks}`;
    const root = mkdtempSync(join(tmpdir(), "stack-operations-"));
    const engine = fakeEngine();
    const clock = fakeClock();
    engine.publish(WEB, "web-old");
    const agent = (over: Omit<FakeAgentOptions, "root"> = {}) => fakeAgent(engine, clock, { root, ...over });
    const deploy = (id: string, commit: string, conf: string, over: Partial<Extract<StackOperationAsk, { op: "begin" }>> = {}, owner = SANDBOX) =>
        begin(id, { source: pushed(files(conf), owner), name: stack, commit, mode: "images", health: HEALTH }, over);
    return { stack, dir: join(stacksRoot(), stack), root, engine, clock, agent, deploy };
};
const conf = (dir: string): string => readFileSync(join(dir, "app.conf"), "utf8");

test("an operation begun again by its id runs once and answers how it stands, until that is collected", async () => {
    const { stack, agent, deploy } = computer();
    const one = agent();
    const ask = deploy("deploy-1", OLD, "one", {});
    const withHook = { ...ask, deploy: { ...(ask as Extract<StackOperationAsk, { op: "begin" }>).deploy, hooks: { postDeploy: "announce" } } } as StackOperationAsk;
    const [first, second] = await Promise.all([one.operations.ask(withHook, GRANTED, SANDBOX), one.operations.ask(withHook, GRANTED, SANDBOX)]);
    expect([first.operation?.state, second.operation?.id]).toEqual(["running", "deploy-1"]);
    await expect(one.operations.ask({ op: "collect", id: "deploy-1", name: stack }, GRANTED, SANDBOX)).rejects.toThrow("still going");
    expect(await ended(one.operations, "deploy-1", stack)).toMatchObject({ state: "succeeded", commit: OLD });
    await one.quiet(stack);

    // Another agent, another day: it still says so, to the sandbox that began it and to no other.
    const two = agent();
    await two.operations.start();
    expect((await two.operations.ask(withHook, GRANTED, SANDBOX)).operation).toMatchObject({ state: "succeeded" });
    expect(await two.operations.ask({ op: "read", id: "deploy-1", name: stack }, GRANTED, "https://sandbox-ffffffffffff.example.dev")).toEqual({});
    expect([...one.hooks, ...two.hooks].map(({ script }) => script)).toEqual(["announce"]);

    await two.operations.ask({ op: "collect", id: "deploy-1", name: stack }, GRANTED, SANDBOX);
    expect(await two.operations.ask({ op: "read", id: "deploy-1", name: stack }, GRANTED, SANDBOX)).toEqual({});
    await two.operations.ask({ op: "collect", id: "deploy-1", name: stack }, GRANTED, SANDBOX);
    await expect(agent().operations.ask(withHook, GRANTED, SANDBOX)).rejects.toThrow("needs an id of its own");
});

test("two deploys of one stack never run over each other, whichever sandbox they come from", async () => {
    const { stack, dir, engine, agent, deploy } = computer();
    const log: string[] = [];
    const one = agent({ onSleep: () => log.push(`waiting on ${conf(dir)}`) });
    const theirs = "https://sandbox-ffffffffffff.example.dev";
    await one.operations.ask(deploy("first", OLD, "one"), GRANTED, SANDBOX);
    await one.operations.ask(deploy("second", NEW, "two", { back: { commit: OLD } }), GRANTED, SANDBOX);
    await one.operations.ask(deploy("theirs", NEW, "three", {}, theirs), GRANTED, theirs);
    expect(one.operations.busy()).toBe(true);
    expect((await ended(one.operations, "second", stack))?.state).toBe("succeeded");
    expect((await ended(one.operations, "first", stack))?.state).toBe("succeeded");
    // Its turn comes, and the stack is another sandbox's by then: refused as deploy_stack refuses it, nothing touched.
    const refused = await ended(one.operations, "theirs", stack, theirs);
    expect(refused).toMatchObject({ state: "failed", error: expect.stringContaining("deployed by another sandbox") });
    await one.quiet(stack);
    expect(one.operations.busy()).toBe(false);
    expect(log).toEqual(["waiting on one", "waiting on two"]);
    expect(conf(dir)).toBe("two");
    expect(Object.keys(engine.running(stack))).toEqual(["web"]);
});

test("a switch turned off refuses the operation before anything is taken", async () => {
    const { stack, dir, agent, deploy } = computer();
    const one = agent();
    await expect(one.operations.ask(deploy("d", OLD, "one"), grantWith(["shell"]), SANDBOX)).rejects.toBeInstanceOf(ScopeError);
    expect(await one.operations.ask({ op: "read", id: "d", name: stack }, GRANTED, SANDBOX)).toEqual({});
    expect(folderAsIs(dir)).toEqual({});
});

test("a version other than the one the sandbox would go back to is never gone back to", async () => {
    const { stack, dir, engine, agent, deploy } = computer();
    const one = agent();
    await one.operations.ask(deploy("first", OLD, "one"), GRANTED, SANDBOX);
    await ended(one.operations, "first", stack);
    engine.publish(WEB, "web-new");
    engine.broken.add("sha256:web-new");
    // The sandbox thinks another commit runs here, so the new version stays where a person or the sandbox can see it.
    await one.operations.ask(deploy("second", NEW, "two", { back: { commit: "f".repeat(40) } }), GRANTED, SANDBOX);
    const stayed = await ended(one.operations, "second", stack);
    expect(stayed).toMatchObject({ state: "failed", error: expect.stringContaining("web is unhealthy") });
    expect(stayed?.back).toBeUndefined();
    expect(conf(dir)).toBe("two");
    // And that one never came up, so a third deploy does not take it for a version to go back to either.
    await one.operations.ask(deploy("third", "3".repeat(40), "three", { back: { commit: NEW } }), GRANTED, SANDBOX);
    expect((await ended(one.operations, "third", stack))?.back).toBeUndefined();
    await one.quiet(stack);
    expect(conf(dir)).toBe("three");
});

test("a .env a person edited stops the deploy before anything changes, and the version before is said to stand", async () => {
    const { stack, dir, agent } = computer();
    const one = agent();
    const of = (id: string, commit: string, env: string, over = {}) => begin(id, { source: pushed(files(id)), name: stack, commit, env }, over);
    await one.operations.ask(of("first", OLD, "A=one\n"), GRANTED, SANDBOX);
    await ended(one.operations, "first", stack);
    await one.quiet(stack);
    writeFileSync(join(dir, ".env"), "A=mine\n");
    const before = folderAsIs(dir);
    await one.operations.ask(of("second", NEW, "A=two\n", { back: { commit: OLD, envDigest: envDigestOf("A=one\n") } }), GRANTED, SANDBOX);
    expect(await ended(one.operations, "second", stack)).toMatchObject({ state: "failed", error: expect.stringContaining("placed or edited by hand"), back: { ok: true, commit: OLD } });
    await one.quiet(stack);
    // the empty state folder a deploy without secrets had may go: nothing is in it
    const { ".intentic-stack/": _empty, ...rest } = before;
    expect(folderAsIs(dir)).toEqual(rest);
});

// An agent that stops while the stack's health is waited for, and the computer as it is when the next one starts.
const stoppedWaiting = async (engineOf: ReturnType<typeof computer>, ask: StackOperationAsk) => {
    const one = engineOf.agent({ onSleep: () => void stopped.push(one.operations.stop()) });
    const stopped: Promise<void>[] = [];
    await one.operations.ask(ask, GRANTED, SANDBOX);
    await one.quiet(engineOf.stack);
    await Promise.all(stopped);
    return one;
};

test("an agent told to stop leaves its operation to the next one, which waits for docker to be there", async () => {
    const world = computer();
    await stoppedWaiting(world, world.deploy("d", OLD, "one"));
    // The computer came back, and docker is not up yet.
    world.engine.state.answers = false;
    let waits = 0;
    const two = world.agent({
        onSleep: () => {
            waits += 1;
            world.engine.state.answers = waits >= 5;
        },
    });
    expect(await two.operations.left()).toBe(true);
    await two.operations.start();
    expect(two.operations.busy()).toBe(true);
    expect(await ended(two.operations, "d", world.stack)).toMatchObject({ state: "succeeded" });
    expect(waits).toBeGreaterThanOrEqual(5);
    // It carried on where it was: compose was not asked to bring it up again.
    expect(two.life.calls.filter((call) => call.includes(" up "))).toEqual([]);
    await two.quiet(world.stack);
    expect(await world.agent().operations.left()).toBe(false);
});

test("a computer that was off past the time limit goes back to the version before", async () => {
    const world = computer();
    const one = world.agent();
    await one.operations.ask(world.deploy("first", OLD, "one"), GRANTED, SANDBOX);
    await ended(one.operations, "first", world.stack);
    await one.quiet(world.stack);
    world.engine.publish(WEB, "web-new");
    await stoppedWaiting(world, world.deploy("second", NEW, "two", { back: { commit: OLD } }));
    world.clock.pass(3 * 60 * 60_000);
    const two = world.agent();
    await two.operations.start();
    expect(await ended(two.operations, "second", world.stack)).toMatchObject({ state: "failed", error: expect.stringContaining("had 14 minutes"), back: { ok: true, commit: OLD } });
    await two.quiet(world.stack);
    expect(conf(world.dir)).toBe("one");
    expect(world.engine.running(world.stack)["web"]?.image).toBe("sha256:web-old");
});

// A stack whose manifest says `onFailure: "stay"` is handed over with nothing to go back to: once its new version has begun
// it may have written what the old one cannot read (2027-01-01), so running out of time must not bring the old one back.
describe("out of time with nothing to go back to", () => {
    const LATE_MS = 31 * 60_000;
    const CUT = { status: null, stdout: "", stderr: "" };
    const late = async (world: ReturnType<typeof computer>, agentOf: () => ReturnType<typeof fakeAgent>, health = HEALTH) => {
        const one = world.agent();
        await one.operations.ask(world.deploy("first", OLD, "one"), GRANTED, SANDBOX);
        await ended(one.operations, "first", world.stack);
        await one.quiet(world.stack);
        world.engine.publish(WEB, "web-new");
        const two = agentOf();
        const ask = begin(
            "second",
            { source: pushed(files("two")), name: world.stack, commit: NEW, mode: "images", health, hooks: { preDeploy: "fetch" } },
            { limitSeconds: 30 * 60 },
        );
        await two.operations.ask(ask, GRANTED, SANDBOX);
        const operation = await ended(two.operations, "second", world.stack);
        await two.quiet(world.stack);
        const ups = two.life.calls.filter((call) => call.includes(" up ")).length;
        return { operation, ups, conf: conf(world.dir), runs: world.engine.running(world.stack)["web"]?.image };
    };

    test("in the hook before compose: the old version was never stopped, and its files are back under it", async () => {
        const world = computer();
        const hook = () => {
            world.clock.pass(LATE_MS);
            return CUT;
        };
        const { operation, ...left } = await late(world, () => world.agent({ hook }));
        expect(operation).toMatchObject({ state: "failed", error: expect.stringContaining("preDeploy") });
        expect(operation?.back).toBeUndefined();
        expect(left).toEqual({ ups: 0, conf: "one", runs: "sha256:web-old" });
    });

    test("in compose, cut off after it had started the new version: that one stays", async () => {
        const world = computer();
        const docker: typeof world.engine.docker = async (args, options) => {
            const done = await world.engine.docker(args, options);
            if (!args.includes("up")) {
                return done;
            }
            world.clock.pass(LATE_MS);
            return CUT;
        };
        const { operation, ...left } = await late(world, () => fakeAgent({ ...world.engine, docker }, world.clock, { root: world.root }));
        expect(operation?.state).toBe("failed");
        expect(operation?.back).toBeUndefined();
        expect(left).toEqual({ ups: 1, conf: "two", runs: "sha256:web-new" });
    });

    test("waiting for it to be healthy: the new version stays", async () => {
        const world = computer();
        world.engine.broken.add("sha256:web-new");
        // Most of the time went before the wait began, so the deploy's limit ends it and not the health check's own.
        const hook = () => {
            world.clock.pass(25 * 60_000);
            return undefined;
        };
        const { operation, ...left } = await late(world, () => world.agent({ hook }), { http: [], timeoutSeconds: 600 });
        expect(operation?.state).toBe("failed");
        expect(operation?.back).toBeUndefined();
        expect((operation?.endedAt ?? 0) - (operation?.startedAt ?? 0)).toBeLessThan(LATE_MS);
        expect(left).toEqual({ ups: 1, conf: "two", runs: "sha256:web-new" });
    });

    test("the computer off for the rest of it: the next agent leaves the new version where it is", async () => {
        const world = computer();
        const one = world.agent();
        await one.operations.ask(world.deploy("first", OLD, "one"), GRANTED, SANDBOX);
        await ended(one.operations, "first", world.stack);
        await one.quiet(world.stack);
        world.engine.publish(WEB, "web-new");
        await stoppedWaiting(world, world.deploy("second", NEW, "two"));
        world.clock.pass(3 * 60 * 60_000);
        const two = world.agent();
        await two.operations.start();
        const operation = await ended(two.operations, "second", world.stack);
        await two.quiet(world.stack);
        expect(operation).toMatchObject({ state: "failed", error: expect.stringContaining("had 14 minutes") });
        expect(operation?.back).toBeUndefined();
        expect([conf(world.dir), world.engine.running(world.stack)["web"]?.image]).toEqual(["two", "sha256:web-new"]);
        expect(two.life.calls.filter((call) => call.includes(" up "))).toEqual([]);
    });
});

test("a deploy made since by an agent without operations stands: the unfinished one is not put back over it", async () => {
    const world = computer();
    await stoppedWaiting(world, world.deploy("d", OLD, "one"));
    await deployStack({ source: pushed(files("made since")), name: world.stack, composeFile: "compose.yaml", commit: NEW }, GRANTED, SANDBOX, world.engine.docker);
    const since = folderAsIs(world.dir);
    const two = world.agent();
    await two.operations.start();
    expect(await ended(two.operations, "d", world.stack)).toMatchObject({ state: "failed", error: expect.stringContaining("took its place") });
    await two.quiet(world.stack);
    expect(folderAsIs(world.dir)[DEPLOY_RECORD]).toBe(since[DEPLOY_RECORD]);
    expect(conf(world.dir)).toBe("made since");
});

test("what a hook prints of a secret is hidden, by the agent that wrote it and by the one that took it up", async () => {
    const world = computer();
    const say = (script: string) => ({ status: 0, stdout: `${script} used very-secret-value`, stderr: "" });
    const ask = begin("d", { source: pushed(files("one")), name: world.stack, commit: OLD, env: "KEY=very-secret-value\n", health: HEALTH, hooks: { preDeploy: "pre", postDeploy: "post" } });
    const stopped: Promise<void>[] = [];
    const one = world.agent({ hook: say, onSleep: () => void stopped.push(one.operations.stop()) });
    await one.operations.ask(ask, GRANTED, SANDBOX);
    await one.quiet(world.stack);
    await Promise.all(stopped);
    const two = world.agent({ hook: say });
    await two.operations.start();
    const said = (await ended(two.operations, "d", world.stack))?.output;
    expect(said).toContain("pre used [hidden]");
    expect(said).toContain("post used [hidden]");
    expect(said).not.toContain("very-secret");
});

test("an image that can only be fetched again is, by its digest, when the version before is gone back to", async () => {
    const world = computer();
    world.engine.state.tagless = true;
    const one = world.agent();
    await one.operations.ask(world.deploy("first", OLD, "one"), GRANTED, SANDBOX);
    await ended(one.operations, "first", world.stack);
    world.engine.publish(WEB, "web-new");
    world.engine.broken.add("sha256:web-new");
    await one.operations.ask(world.deploy("second", NEW, "two", { back: { commit: OLD } }), GRANTED, SANDBOX);
    expect(await ended(one.operations, "second", world.stack)).toMatchObject({ state: "failed", back: { ok: true } });
    expect(world.engine.running(world.stack)["web"]).toMatchObject({ image: "sha256:web-old", ref: "ghcr.io/me/web@sha256:web-old" });
    expect(one.logged.some((line) => line.includes("could not be held"))).toBe(true);
});

test("a version before that will not come up again is said, and is not one the next deploy goes back to", async () => {
    const world = computer();
    const one = world.agent();
    await one.operations.ask(world.deploy("first", OLD, "one"), GRANTED, SANDBOX);
    await ended(one.operations, "first", world.stack);
    world.engine.publish(WEB, "web-new");
    world.engine.broken.add("sha256:web-new");
    world.engine.broken.add("sha256:web-old");
    const back = { commit: OLD, health: HEALTH };
    await one.operations.ask(world.deploy("second", NEW, "two", { back }), GRANTED, SANDBOX);
    expect(await ended(one.operations, "second", world.stack)).toMatchObject({ state: "failed", back: { ok: false, commit: OLD, error: expect.stringContaining("web is unhealthy") } });
    await one.quiet(world.stack);
    expect(conf(world.dir)).toBe("one");
    await one.operations.ask(world.deploy("third", NEW, "three", { back }), GRANTED, SANDBOX);
    expect((await ended(one.operations, "third", world.stack))?.back).toBeUndefined();
});
