import { cpSync, mkdtempSync, readdirSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mapPool } from "@intentic/base/async";
import type { StackOperation } from "@intentic/sandbox-contract/schemas/device-stacks";
import type { ExecResult } from "../../../../sync/exec.js";
import { envDigestOf } from "../stack-state.js";
import { stacksRoot } from "../stacks.js";
import { begin, ended, fakeAgent, fakeClock, fakeEngine, folderAsIs, type Fuse, GRANTED, NEW, OLD, pushed, SANDBOX, stoppableDisk } from "./operations-testing.js";

// AN AGENT STOPPED AT EVERY SINGLE THING IT DOES. Each case runs a deploy on real folders against a docker in memory and
// stops the agent dead at one change it makes (a file, a rename, a docker call, a hook), before it or half-way through it;
// another agent then starts on the same disk and the same docker, and the sandbox asks by id, as it would. The stack must
// end whole on the new version or whole on the one before, and the answer must say which.

stoppableDisk((name, made) => void jest.mock(name, made));

const WEB = "ghcr.io/me/web:main";
const compose = (services: Readonly<Record<string, unknown>>): string => JSON.stringify({ services });
const OLD_FILES = {
    "compose.yaml": compose({ web: { image: WEB, build: "web.built" }, db: { image: "postgres:18" } }),
    "web.built": "web-old",
    "conf/app.conf": "the configuration of the version before, longer than the next one\n",
    "only-before.txt": "kept, as a deploy deletes nothing\n",
};
const NEW_FILES = {
    "compose.yaml": compose({ web: { image: WEB, build: "web.built" }, db: { image: "postgres:18" }, worker: { image: WEB } }),
    "web.built": "web-new",
    "conf/app.conf": "the next configuration\n",
    "conf/more/deep.conf": "a file that was not there\n",
};
const OLD_ENV = "TOKEN=the-secret-from-before\n";
const NEW_ENV = "TOKEN=the-secret-of-the-next\n";
const login = (password: string) => [{ host: "ghcr.io", username: "me", password }];
const SECRETS = ["the-secret-from-before", "the-secret-of-the-next", "the-login-from-before", "the-login-of-the-next"].flatMap((secret) => [secret, Buffer.from(`me:${secret}`).toString("base64")]);
const OLD_HOOKS = { preDeploy: "old-pre", postDeploy: "old-post" };
const NEW_HOOKS = { preDeploy: "new-pre", postDeploy: "new-post" };
const HEALTH = { http: ["http://127.0.0.1:8080/health"], timeoutSeconds: 30 };

interface Scenario {
    readonly name: string;
    // Whether a version is there before, and whether the sandbox says to go back to it.
    readonly before: "goes back" | "stays" | "none";
    readonly mode?: "build";
    // What goes wrong with the new version.
    readonly wrong?: "unhealthy" | "new-pre" | "new-post";
    // Everything that came of it over all the stops: how it was answered, and where the stack was then found.
    readonly ends: readonly string[];
    // On a disk that has no hard links, where the `.env` there before is moved aside instead.
    readonly linkless?: true;
}

const SCENARIOS: readonly Scenario[] = [
    { name: "one that comes up", before: "goes back", ends: ["came up, on next", "went back, on before"] },
    { name: "one that never turns healthy", before: "goes back", wrong: "unhealthy", ends: ["went back, on before"] },
    { name: "one that never turns healthy, on a disk without hard links", before: "goes back", wrong: "unhealthy", linkless: true, ends: ["went back, on before"] },
    { name: "one built on the computer that never turns healthy", before: "goes back", mode: "build", wrong: "unhealthy", ends: ["went back, on before"] },
    { name: "one whose preDeploy hook fails", before: "goes back", wrong: "new-pre", ends: ["went back, on before"] },
    { name: "one whose postDeploy hook fails", before: "goes back", wrong: "new-post", ends: ["went back, on before"] },
    { name: "one with nothing to go back to that never turns healthy", before: "stays", wrong: "unhealthy", ends: ["failed, on before", "failed, on next"] },
    { name: "a first deploy that comes up", before: "none", ends: ["came up, on next", "failed, on next", "failed, on next, not started"] },
    { name: "a first deploy that never turns healthy", before: "none", wrong: "unhealthy", ends: ["failed, on next", "failed, on next, not started"] },
];

const AT_ONCE = 24;
// Every how many of the first stops a second one is tried too, and how far into the next agent's work those are spread.
const TWICE_EVERY = 3;
const TWICE_WITHIN = 90;

let stacks = 0;
const newStack = () => {
    stacks += 1;
    const stack = `shop-${stacks}`;
    return { stack, dir: join(stacksRoot(), stack), root: mkdtempSync(join(tmpdir(), "stack-operations-")) };
};

// Computers with the version before on them, all alike: that version is deployed once and the others are copies.
const computers = async (scenario: Scenario) => {
    const mode = { mode: scenario.mode ?? ("images" as const) };
    const first = { ...newStack(), engine: fakeEngine() };
    first.engine.publish(WEB, "web-old");
    first.engine.publish("postgres:18", "db");
    if (scenario.before !== "none") {
        const agent = fakeAgent(first.engine, fakeClock(), { root: first.root });
        const old = { source: pushed(OLD_FILES), name: first.stack, commit: OLD, env: OLD_ENV, registries: login("the-login-from-before"), hooks: OLD_HOOKS, health: HEALTH, ...mode };
        await agent.operations.ask(begin("the-one-before", old), GRANTED, SANDBOX);
        expect((await ended(agent.operations, "the-one-before", first.stack))?.state).toBe("succeeded");
        await agent.quiet(first.stack);
    }
    first.engine.publish(WEB, "web-new");
    const source = pushed(NEW_FILES);
    return () => {
        const { stack, dir, root } = newStack();
        if (scenario.before !== "none") {
            cpSync(first.dir, dir, { recursive: true, preserveTimestamps: true });
        }
        const engine = first.engine.copied(first.stack, stack);
        const before = { folder: folderAsIs(dir), running: engine.running(stack) };
        const ask = begin(
            "the-next",
            { source, name: stack, commit: NEW, env: NEW_ENV, registries: login("the-login-of-the-next"), hooks: NEW_HOOKS, health: HEALTH, ...mode },
            scenario.before === "goes back" ? { back: { commit: OLD, envDigest: envDigestOf(OLD_ENV), health: HEALTH, hooks: OLD_HOOKS } } : {},
        );
        return { stack, dir, root, engine, clock: fakeClock(), before, ask };
    };
};
type World = ReturnType<Awaited<ReturnType<typeof computers>>>;

interface Ended {
    readonly operation: StackOperation;
    // By life: the step it died at, and whether the operation was unknown to the next one.
    readonly deaths: readonly string[];
    readonly forgotten: boolean;
    readonly hooks: readonly string[];
    // Everything the last agent changed, in order.
    readonly calls: readonly string[];
}

// Where a secret may be, and nowhere else: where compose and docker read it, and what was there before, held for going back.
const SECRET_PLACES = /^(?:\.env|\.\.env\.[0-9a-f]{12}\.tmp|\.intentic-stack\/(?:before\/)?docker\/(?:config\.json|\.config\.json\.[0-9a-f]{12}\.tmp)|\.intentic-stack\/before\/\.env)$/;
const secretsAstray = ({ dir, root }: World): string[] => {
    const folder = folderAsIs(dir);
    const astray = Object.entries(folder).filter(([path, text]) => SECRETS.some((secret) => text.includes(secret)) && (!SECRET_PLACES.test(path) || !text.startsWith("600 ")));
    if (Object.keys(folder).some((path) => path.startsWith(".intentic-stack/")) && (statSync(join(dir, ".intentic-stack")).mode & 0o777) !== 0o700) {
        astray.push([".intentic-stack", "open to others"]);
    }
    const kept = readdirSync(root, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile());
    return [...astray.map(([path]) => path), ...kept.filter((entry) => SECRETS.some((secret) => readFileSync(join(entry.parentPath, entry.name), "utf8").includes(secret))).map((entry) => entry.name)];
};

// The sandbox's side of it, over as many agents as `fuses` ends: hand it over, ask by id, and hand it over again when the
// computer says it does not know it.
const deployed = async (world: World, { wrong, linkless }: Pick<Scenario, "wrong" | "linkless">, fuses: readonly Fuse[]): Promise<Ended> => {
    if (wrong === "unhealthy") {
        world.engine.broken.add("sha256:web-new");
    }
    const { ask } = world;
    const hook = (script: string): ExecResult | undefined => (script === wrong ? { status: 1, stdout: "", stderr: `${script} failed` } : undefined);
    const deaths: string[] = [];
    const hooks: string[] = [];
    let forgotten = false;
    for (const fuse of [...fuses, undefined]) {
        const agent = fakeAgent(world.engine, world.clock, { root: world.root, fuse, hook, links: linkless !== true });
        const work = agent.act(async () => {
            await agent.operations.start();
            let operation = await ended(agent.operations, ask.id, world.stack);
            if (operation === undefined) {
                forgotten ||= deaths.length > 0;
                await agent.operations.ask(ask, GRANTED, SANDBOX);
                operation = await ended(agent.operations, ask.id, world.stack);
            }
            await agent.quiet(world.stack);
            return operation;
        });
        const operation = await Promise.race([work, agent.life.settled().then(() => undefined)]);
        hooks.push(...agent.hooks.map(({ script }) => script));
        if (!agent.life.dead) {
            if (operation === undefined) {
                throw new Error("the operation is not known, and was just handed over");
            }
            return { operation, deaths, forgotten, hooks, calls: agent.life.calls };
        }
        expect(secretsAstray(world)).toEqual([]);
        deaths.push(agent.life.steps.at(-1) ?? "");
    }
    throw new Error("unreachable: the last agent has no fuse");
};

// A folder without what differs between two deploys of the same thing, and without the pins going back may add.
const settled = (folder: Readonly<Record<string, string>>): Readonly<Record<string, string>> => {
    const { ".intentic-stack/pins.yaml": _pins, ".intentic-deploy.json": record = "", ...rest } = folder;
    return record === "" ? rest : { ...rest, record: record.replace(/"deployedAt":\s*"[^"]*"/, "").replace(/"cameUp":\s*(?:true|false)/, "") };
};
const runs = (running: World["before"]["running"]): Record<string, string> => Object.fromEntries(Object.entries(running).map(([service, { image, env }]) => [service, `${image} with ${env.trim()}`]));

// Which version the stack is on, all of it: its files, its secrets, its record and what runs. "neither" comes with the
// whole of it, to be read in the failure.
const standsOn = (world: World, next: World["before"]): string => {
    const now = { folder: settled(folderAsIs(world.dir)), running: runs(world.engine.running(world.stack)) };
    const versions = {
        before: { folder: settled(world.before.folder), running: runs(world.before.running) },
        next: { folder: settled(next.folder), running: runs(next.running) },
        "next, not started": { folder: settled(next.folder), running: {} },
    };
    return Object.entries(versions).find(([, version]) => Bun.deepEquals(now, version))?.[0] ?? `neither: ${JSON.stringify(now, undefined, 2)}`;
};

const answered = ({ state, back }: StackOperation): string => (state === "succeeded" ? "came up" : back === undefined ? "failed" : back.ok ? "went back" : "could not go back");

describe.each(SCENARIOS)("$name", (scenario) => {
    test("ends whole on one version, and says which, wherever its agent stops", async () => {
        const computer = await computers(scenario);
        // The next version as it stands when nothing stopped it and nothing was wrong with it.
        const perfect = computer();
        expect(answered((await deployed(perfect, {}, [])).operation)).toBe("came up");
        const as = JSON.stringify({ folder: folderAsIs(perfect.dir), running: perfect.engine.running(perfect.stack) });
        const nextOf = (stack: string): World["before"] => JSON.parse(as.replaceAll(perfect.stack, stack)) as World["before"];

        const { calls } = await deployed(computer(), scenario, []);
        // Just after one change is just before the next, so "after" is asked of the last one only.
        const stops: readonly Fuse[] = [
            ...calls.flatMap((call, index) => [{ at: index + 1, when: "before" as const }, ...(call.startsWith("copyFile") ? [{ at: index + 1, when: "half" as const }] : [])]),
            { at: calls.length, when: "after" },
        ];
        const cases = stops.flatMap((stop, index) => [[stop], ...(index % TWICE_EVERY === 0 ? [[stop, { at: 1 + ((index * 7) % TWICE_WITHIN), when: stop.when }]] : [])]);
        const ends = new Set<string>();
        const handedOverAgain = new Set<string>();
        await mapPool(cases, AT_ONCE, async (fuses) => {
            const world = computer();
            const { operation, deaths, forgotten, hooks } = await deployed(world, scenario, fuses);
            ends.add(`${answered(operation)}, on ${standsOn(world, nextOf(world.stack))}`);
            if (forgotten) {
                handedOverAgain.add(deaths[0] ?? "");
            }
            // Never run twice, as how the first run ended is not known.
            expect(hooks.filter((script) => script === "new-pre").length).toBeLessThanOrEqual(1);
            expect(hooks.filter((script) => script === "new-post").length).toBeLessThanOrEqual(1);
            expect(secretsAstray(world)).toEqual([]);
        });
        expect([...ends].toSorted()).toEqual([...scenario.ends]);
        // Forgotten only where nothing of the stack was left changed, and always there: the secrets went with the agent.
        expect([...handedOverAgain].toSorted()).toEqual(["accepted", "before it is taken", "placing", "saving"]);
        // One deploy is run several hundred times over, on real folders, once for every single thing that can be stopped.
    }, 300_000);
});
