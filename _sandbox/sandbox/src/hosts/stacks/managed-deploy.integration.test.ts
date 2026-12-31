import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DeviceStackManagedDeployInput, DeviceStacks, StackOperation, StackOperationAnswer, StackOperationAsk } from "@intentic/sandbox-contract/schemas/device-stacks";
import type { DeviceFeature } from "@intentic/sandbox-contract/schemas/hosts";
import type { StackGrant } from "@intentic/sandbox-contract/schemas/stack-grants";
import { ORPCError } from "@orpc/server";
import { gitOut } from "../../harness/route-fakes.testing.js";
import { markerFor } from "../../secrets/marks/secret-marks.js";
import type { SecretUse } from "../../secrets/secret-uses.js";
import { memoryGrants } from "../../grants/grants.js";
import { deviceStacks } from "./device-stacks.js";
import { STACK_DEVICE, stackDevice, type StackDeviceOptions, type ToolAnswer, type ToolCall } from "./device-stacks.testing.js";
import { deployManaged, type ManagedDeployDeps } from "./managed-deploy.js";

// A managed deploy against real git and the fake computer (device-stacks.testing.ts): the grant checked before anything
// is filled, the `.env` and logins as the machine receives them, the marks and names it answers, how each way it can end
// reads by status, and that no secret value is in an answer, an error or the uses log.

let root: string;
let head: string;

const MANAGED: readonly DeviceFeature[] = ["stacks", "programs", "stacks-managed"];
const MARK_KEY = Buffer.alloc(32, 3);
// Values chosen to be found if they leak anywhere.
const STORED = { DB_PASSWORD: "pw-Zq8$x'y\"z", REGISTRY_PAT: "ghp_regpat0000xyz" } as const;
const HELD = new Map<string, string>(Object.entries(STORED));

beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "intentic-managed-deploy-"));
    const dir = join(root, "shop");
    await mkdir(dir, { recursive: true });
    await gitOut(dir, "init", "-q", "-b", "main");
    await writeFile(join(dir, "compose.yaml"), "services:\n  web:\n    image: ghcr.io/o/web:main\n");
    await gitOut(dir, "add", "-A");
    await gitOut(dir, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "work");
    head = await gitOut(dir, "rev-parse", "HEAD");
});

afterEach(async () => {
    await rm(root, { recursive: true, force: true });
});

const NO_STACKS: DeviceStacks = { root: "/home/me/.intentic/stacks", stacks: [] };

// The machine: no stacks listed unless a suite says, and a deploy that came up and printed `printed`.
const machine =
    (over: { readonly stacks?: DeviceStacks; readonly deploy?: (call: ToolCall) => ToolAnswer; readonly printed?: string } = {}) =>
    async (call: ToolCall): Promise<ToolAnswer> => {
        if (call.tool === "list_stacks") {
            return { text: JSON.stringify(over.stacks ?? NO_STACKS) };
        }
        if (call.tool === "deploy_stack") {
            return over.deploy?.(call) ?? { text: JSON.stringify({ path: "/home/me/.intentic/stacks/web", output: over.printed ?? "", envDigest: "abc", healthySeconds: 4 }) };
        }
        return { text: "" };
    };

interface FixtureOptions extends Pick<StackDeviceOptions, "online" | "features" | "stage" | "operation" | "tool"> {
    readonly grants?: readonly StackGrant[];
}
const fixture = ({ grants, ...device }: FixtureOptions = {}) => {
    const computer = stackDevice({ root, features: MANAGED, tool: machine(), ...device });
    const logged: string[] = [];
    const uses: SecretUse[] = [];
    const fetched: string[] = [];
    const deps: ManagedDeployDeps = {
        device: computer.services,
        grants: memoryGrants(undefined, (grants ?? [{ repo: "shop", stack: "web", device: STACK_DEVICE, secrets: ["DB_PASSWORD", "REGISTRY_PAT"] }]).map((grant) => ({ kind: "stack", ...grant }))),
        secrets: { own: async (name) => HELD.get(name), heldElsewhere: async () => undefined, gates: async () => [] },
        marks: { marker: async () => markerFor(MARK_KEY) },
        uses: {
            record: async (use) => {
                uses.push(use);
            },
        },
        fetchRemote: async (dir) => {
            fetched.push(dir);
            return "it has no remote";
        },
        now: () => 1_700_000_000_000,
        log: (message) => void logged.push(message),
        pace: { callMs: 400, readSeconds: 1, retryMs: 5 },
    };
    return { ...computer, deps, uses, fetched, logged };
};

const INPUT: DeviceStackManagedDeployInput = {
    id: STACK_DEVICE,
    name: "web",
    repo: "shop",
    mode: "images",
    env: { DB_PASSWORD: "{{secret:DB_PASSWORD}}", TAG: "0123abcd" },
    registries: [{ host: "ghcr.io", username: "ci", password: "{{secret:REGISTRY_PAT}}" }],
    health: { timeoutSeconds: 60, http: [] },
};

const noValueIn = (text: string): void => {
    for (const value of Object.values(STORED)) {
        expect(text).not.toContain(value);
    }
};

test("the stack's .env and logins reach deploy_stack filled, and the answer names and marks each secret without a value", async () => {
    const { deps, tools, uses } = fixture({ tool: machine({ printed: `logged in as ci with ${STORED.REGISTRY_PAT}` }) });

    const answer = await deployManaged(deps, INPUT);

    const mark = markerFor(MARK_KEY);
    expect(answer).toEqual({
        stack: "web",
        commit: head,
        path: "/home/me/.intentic/stacks/web",
        output: "logged in as ci with {{secret:REGISTRY_PAT}}",
        envDigest: "abc",
        healthySeconds: 4,
        secretNames: ["DB_PASSWORD", "REGISTRY_PAT"],
        secretMarks: { DB_PASSWORD: mark("DB_PASSWORD", STORED.DB_PASSWORD), REGISTRY_PAT: mark("REGISTRY_PAT", STORED.REGISTRY_PAT) },
    });
    noValueIn(JSON.stringify(answer));
    const deployed = tools.find((call) => call.tool === "deploy_stack");
    expect(deployed?.args).toEqual({
        source: expect.stringMatching(/^\/home\/me\/\.intentic\/runs\/stack-web\//u),
        name: "web",
        composeFile: "compose.yaml",
        commit: head,
        mode: "images",
        env: `DB_PASSWORD="pw-Zq8$$x'y\\"z"\nTAG=0123abcd\n`,
        registries: [{ host: "ghcr.io", username: "ci", password: STORED.REGISTRY_PAT }],
        health: { timeoutSeconds: 60, http: [] },
    });
    expect(uses).toEqual([
        { name: "DB_PASSWORD", lane: "deploy", detail: "web on rog", at: 1_700_000_000_000 },
        { name: "REGISTRY_PAT", lane: "deploy", detail: "web on rog", at: 1_700_000_000_000 },
    ]);
});

test("names the grant does not cover are refused by name before anything is filled, listed or carried", async () => {
    const { deps, tools, staging, uses } = fixture({
        grants: [{ repo: "shop", stack: "web", device: STACK_DEVICE, secrets: ["DB_PASSWORD"], grantedAt: "2026-11-25T00:00:00.000Z" }],
    });
    const refusal = deployManaged(deps, { ...INPUT, env: { ...INPUT.env, API: "{{secret:API_TOKEN}}" } });
    await expect(refusal).rejects.toMatchObject({
        code: "FORBIDDEN",
        message: expect.stringContaining("`secrets grant-stack shop web rog API_TOKEN REGISTRY_PAT`"),
    });
    expect([tools, staging, uses]).toEqual([[], [], []]);
});

test("a value that cannot be filled is refused before the machine is asked, in words with no value in them", async () => {
    const { deps, tools, staging } = fixture({ grants: [{ repo: "shop", stack: "web", device: STACK_DEVICE, secrets: ["NOWHERE"], grantedAt: "2026-11-25T00:00:00.000Z" }] });
    await expect(deployManaged(deps, { ...INPUT, env: { A: "{{secret:NOWHERE}}" }, registries: [] })).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    expect([tools, staging]).toEqual([[], []]);
});

test("a stack another sandbox deployed there is refused, and nothing is carried to it", async () => {
    const owned: DeviceStacks = {
        ...NO_STACKS,
        stacks: [{ name: "web", status: "running(1)", configFiles: [], managed: true, owner: { sandbox: "https://other.example.dev", you: false }, sandbox: false, services: [] }],
    };
    const { deps, staging, uses } = fixture({ tool: machine({ stacks: owned }) });
    await expect(deployManaged(deps, INPUT)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect([staging, uses]).toEqual([[], []]);
});

test("the machine's own word that the deploy failed is 422, with every value it echoed put back as its reference", async () => {
    const said = `hook failed: echo ${STORED.DB_PASSWORD}`;
    const { deps } = fixture({ tool: machine({ deploy: () => ({ text: said, refused: true }) }) });
    const failure = await deployManaged(deps, INPUT).then(
        () => undefined,
        (error: unknown) => error,
    );
    expect(failure).toMatchObject({ code: "UNPROCESSABLE_CONTENT", message: "hook failed: echo {{secret:DB_PASSWORD}}" });
    noValueIn(failure instanceof Error ? failure.message : "");
});

test("a named commit resolves to its full sha, and one the checkout lacks is fetched for before it is refused", async () => {
    const { deps, tools, fetched } = fixture();
    expect((await deployManaged(deps, { ...INPUT, commit: head.slice(0, 9) })).commit).toBe(head);
    await expect(deployManaged(deps, { ...INPUT, commit: "deadbeef00" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(fetched).toEqual([join(root, "shop")]);
    expect(tools.filter((call) => call.tool === "deploy_stack")).toHaveLength(1);
});

test("whose stack it would replace is read off the computer now, not off the boards' last listing, and they list anew after it", async () => {
    const { deps, tools, services } = fixture();
    const boards = () => deviceStacks(services, STACK_DEVICE);
    await boards();
    await deployManaged(deps, INPUT);
    await boards();
    await boards();
    expect(tools.map((call) => call.tool)).toEqual(["list_stacks", "list_stacks", "deploy_stack", "list_stacks"]);
});

// ---- handed over whole ---------------------------------------------------------------------------------------------

// The computer's agent, holding what was handed to it in memory: `next` is what each read answers, the last one for good.
// `lose` makes one call's request or its answer go missing with the link.
const holding = (next: readonly Partial<StackOperation>[]) => {
    const held = new Map<string, StackOperation>();
    let reads = 0;
    const link: { lose?: { readonly op: StackOperationAsk["op"]; readonly what: "request" | "answer" } | undefined } = {};
    const answerTo = (ask: StackOperationAsk): StackOperationAnswer => {
        const found = held.get(ask.id);
        if (ask.op === "begin") {
            const taken: StackOperation = found ?? {
                id: ask.id,
                name: ask.deploy.name,
                commit: ask.deploy.commit,
                state: "running",
                step: "accepted",
                revision: 1,
                startedAt: 1,
                deadlineAt: 2,
                path: "/home/me/.intentic/stacks/web",
                output: "",
                ...(ask.secretMarks === undefined ? {} : { secretMarks: ask.secretMarks }),
            };
            held.set(ask.id, taken);
            return { operation: taken };
        }
        if (found === undefined) {
            return {};
        }
        if (ask.op === "collect") {
            held.delete(ask.id);
            return {};
        }
        const now = { ...found, ...next[Math.min(reads, next.length - 1)], revision: found.revision + 1 };
        reads += 1;
        held.set(ask.id, now);
        return { operation: now };
    };
    const operation = async (ask: StackOperationAsk): Promise<StackOperationAnswer> => {
        const { lose } = link;
        const lost = lose?.op === ask.op;
        if (lost) {
            link.lose = undefined;
        }
        if (lost && lose.what === "request") {
            throw new Error("the socket closed");
        }
        const answer = answerTo(ask);
        if (lost) {
            throw new Error("the socket closed");
        }
        return answer;
    };
    return { operation, held, link };
};

const OPERATED: readonly DeviceFeature[] = [...MANAGED, "stacks-operations"];
const BACK = { commit: "1".repeat(40) };
const operatedAs = (ask: "start" | "follow" | "collect"): DeviceStackManagedDeployInput => ({
    ...INPUT,
    commit: head,
    operation: { id: "dep-1", ask, ...(ask === "start" ? { back: BACK, limitSeconds: 600 } : {}) },
});
const CAME_UP: Partial<StackOperation> = {
    state: "succeeded",
    step: "finishing",
    endedAt: 2,
    output: `logged in with ${STORED.REGISTRY_PAT}`,
    digests: { web: "ghcr.io/o/web@sha256:1" },
    envDigest: "abc",
    healthySeconds: 4,
};

test("a deploy handed over whole is taken once, waited for, and answered with the names and marks it went with", async () => {
    const agent = holding([{ step: "up" }, CAME_UP]);
    const { deps, tools, operations, uses } = fixture({ features: OPERATED, operation: agent.operation });

    const answer = await deployManaged(deps, operatedAs("start"));

    const mark = markerFor(MARK_KEY);
    const secretMarks = { DB_PASSWORD: mark("DB_PASSWORD", STORED.DB_PASSWORD), REGISTRY_PAT: mark("REGISTRY_PAT", STORED.REGISTRY_PAT) };
    expect(answer).toEqual({
        stack: "web",
        commit: head,
        path: "/home/me/.intentic/stacks/web",
        output: "logged in with {{secret:REGISTRY_PAT}}",
        digests: { web: "ghcr.io/o/web@sha256:1" },
        envDigest: "abc",
        healthySeconds: 4,
        secretNames: ["DB_PASSWORD", "REGISTRY_PAT"],
        secretMarks,
        operation: { id: "dep-1", state: "succeeded", step: "finishing" },
    });
    expect(tools.map((call) => call.tool)).toEqual(["list_stacks"]);
    expect(operations.filter((ask) => ask.op === "begin")).toEqual([
        {
            op: "begin",
            id: "dep-1",
            deploy: expect.objectContaining({ name: "web", commit: head, mode: "images", env: expect.stringContaining("pw-Zq8"), health: INPUT.health }),
            back: BACK,
            limitSeconds: 600,
            secretMarks,
        },
    ]);
    expect(uses.map(({ name }) => name)).toEqual(["DB_PASSWORD", "REGISTRY_PAT"]);

    // Asked again, by a daemon that restarted meanwhile or by one that did not: joined, with nothing filled or carried.
    const later = fixture({ features: OPERATED, operation: agent.operation, grants: [] });
    expect(await deployManaged(later.deps, operatedAs("start"))).toEqual(answer);
    expect([later.staging, later.uses, later.operations.map(({ op }) => op)]).toEqual([[], [], ["read"]]);
});

test("a failed one is answered as it ended, gone back or not, with every value put back as its reference", async () => {
    const agent = holding([
        { state: "failed", endedAt: 2, step: "health", error: `web said ${STORED.DB_PASSWORD}`, back: { ok: true, commit: BACK.commit, output: STORED.DB_PASSWORD } },
    ]);
    const { deps } = fixture({ features: OPERATED, operation: agent.operation });
    const answer = await deployManaged(deps, operatedAs("start"));
    expect(answer.operation).toEqual({
        id: "dep-1",
        state: "failed",
        step: "health",
        error: "web said {{secret:DB_PASSWORD}}",
        back: { ok: true, commit: BACK.commit, output: "{{secret:DB_PASSWORD}}" },
    });
    noValueIn(JSON.stringify(answer));
});

test("one that begins to go back is said at once, and followed to its end by the next call", async () => {
    const agent = holding([{ step: "health" }, { state: "going-back", error: "web is unhealthy" }, { state: "failed", endedAt: 2, back: { ok: true, commit: BACK.commit } }]);
    const { deps } = fixture({ features: OPERATED, operation: agent.operation });
    expect((await deployManaged(deps, operatedAs("start"))).operation).toEqual({ id: "dep-1", state: "going-back", step: "health", error: "web is unhealthy" });
    expect((await deployManaged(deps, operatedAs("follow"))).operation).toMatchObject({ state: "failed", back: { ok: true } });
});

// THE LINK STOPPED AT EACH CALL OF A HAND-OVER: what the caller reads, and what its next call finds. In none of them is
// the deploy begun twice.
describe("the link stops", () => {
    const begins = (operations: readonly StackOperationAsk[]): number => operations.filter(({ op }) => op === "begin").length;

    test("before the computer is asked anything: refused as offline, and nothing is filled or carried", async () => {
        const { deps, uses, staging } = fixture({ features: OPERATED, online: false });
        await expect(deployManaged(deps, operatedAs("start"))).rejects.toMatchObject({ code: "CONFLICT" });
        expect([uses, staging]).toEqual([[], []]);
    });

    test("while it is asked whether it has the operation: no answer, and nothing is filled or carried", async () => {
        const agent = holding([CAME_UP]);
        agent.link.lose = { op: "read", what: "answer" };
        const { deps, uses, staging, operations } = fixture({ features: OPERATED, operation: agent.operation });
        await expect(deployManaged(deps, operatedAs("start"))).rejects.toMatchObject({ code: "BAD_GATEWAY" });
        expect([uses, staging, begins(operations)]).toEqual([[], [], 0]);
    });

    test("while the repository is carried: no answer, and nothing was handed over", async () => {
        const agent = holding([CAME_UP]);
        const { deps, operations } = fixture({
            features: OPERATED,
            operation: agent.operation,
            stage: async (op) => {
                if (op.op === "chunk") {
                    throw new Error("the socket closed");
                }
                return {};
            },
        });
        await expect(deployManaged(deps, operatedAs("start"))).rejects.toMatchObject({ code: "BAD_GATEWAY" });
        expect(begins(operations)).toBe(0);
        expect((await deployManaged(deps, operatedAs("follow"))).operation).toEqual({ id: "dep-1", state: "unknown" });
    });

    test("before the hand-over arrives: the computer says it has none, which is the caller's leave to begin it again", async () => {
        const agent = holding([CAME_UP]);
        agent.link.lose = { op: "begin", what: "request" };
        const { deps } = fixture({ features: OPERATED, operation: agent.operation });
        expect((await deployManaged(deps, operatedAs("start"))).operation).toEqual({ id: "dep-1", state: "unknown" });
        expect((await deployManaged(deps, operatedAs("start"))).operation?.state).toBe("succeeded");
    });

    test("after it arrived and before its answer came: found by its id and waited for", async () => {
        const agent = holding([{ step: "up" }, CAME_UP]);
        agent.link.lose = { op: "begin", what: "answer" };
        const { deps, operations } = fixture({ features: OPERATED, operation: agent.operation });
        expect((await deployManaged(deps, operatedAs("start"))).operation?.state).toBe("succeeded");
        expect(begins(operations)).toBe(1);
    });

    test("while it is waited for, and back before the call is over: waited out inside it", async () => {
        const agent = holding([{ step: "up" }, CAME_UP]);
        let online = true;
        const { deps, operations } = fixture({
            features: OPERATED,
            online: () => online,
            operation: async (ask) => {
                const answer = await agent.operation(ask);
                if (ask.op === "read" && answer.operation?.step === "up") {
                    online = false;
                    setTimeout(() => {
                        online = true;
                    }, 50);
                }
                return answer;
            },
        });
        expect((await deployManaged(deps, operatedAs("start"))).operation?.state).toBe("succeeded");
        expect(begins(operations)).toBe(1);
    });

    test("while it is waited for, and away longer: said as it last stood, then refused as offline until it is back", async () => {
        const agent = holding([{ step: "up" }]);
        let online = true;
        const { deps } = fixture({
            features: OPERATED,
            online: () => online,
            operation: async (ask) => {
                const answer = await agent.operation(ask);
                online = answer.operation?.step !== "up";
                return answer;
            },
        });
        expect((await deployManaged(deps, operatedAs("start"))).operation).toEqual({ id: "dep-1", state: "running", step: "up" });
        await expect(deployManaged(deps, operatedAs("follow"))).rejects.toMatchObject({ code: "CONFLICT" });
    });
});

test("an operation the computer forgot is said to be unknown, and following it never starts it", async () => {
    const agent = holding([{ step: "saving" }]);
    const { deps, operations } = fixture({
        features: OPERATED,
        operation: async (ask) => {
            const answer = await agent.operation(ask);
            // The agent stopped before it had changed anything, and the next one threw it away.
            agent.held.clear();
            return answer;
        },
    });
    expect((await deployManaged(deps, operatedAs("start"))).operation).toEqual({ id: "dep-1", state: "unknown" });
    expect((await deployManaged(deps, operatedAs("follow"))).operation).toEqual({ id: "dep-1", state: "unknown" });
    expect(operations.map(({ op }) => op)).toEqual(["read", "begin", "read", "read"]);
});

test("the computer's refusal to take one is passed on in its words, and one still going is not collected", async () => {
    const off = fixture({
        features: OPERATED,
        operation: async (ask) => {
            if (ask.op === "begin") {
                throw new ORPCError("FORBIDDEN", { message: 'Refused: "Run commands" is off' });
            }
            return {};
        },
    });
    await expect(deployManaged(off.deps, operatedAs("start"))).rejects.toMatchObject({ code: "FORBIDDEN", message: 'Refused: "Run commands" is off' });
    const busy = fixture({
        features: OPERATED,
        operation: async () => {
            throw new ORPCError("BAD_REQUEST", { message: "The deploy dep-1 is still going" });
        },
    });
    await expect(deployManaged(busy.deps, operatedAs("collect"))).rejects.toMatchObject({ code: "CONFLICT" });

    const agent = holding([CAME_UP]);
    const done = fixture({ features: OPERATED, operation: agent.operation });
    await deployManaged(done.deps, operatedAs("start"));
    expect((await deployManaged(done.deps, operatedAs("collect"))).operation).toEqual({ id: "dep-1", state: "collected" });
    expect(agent.held.size).toBe(0);
});

test("a computer whose agent has no operations is deployed to as before, said in one line, and holds none to follow", async () => {
    const { deps, tools, operations, logged } = fixture();
    const answer = await deployManaged(deps, operatedAs("start"));
    expect(answer).toMatchObject({ stack: "web", envDigest: "abc" });
    expect(answer.operation).toBeUndefined();
    expect(tools.map((call) => call.tool)).toEqual(["list_stacks", "deploy_stack"]);
    expect(operations).toEqual([]);
    expect(logged).toEqual([expect.stringContaining("this sandbox drives it, as before")]);
    await expect(deployManaged(deps, operatedAs("follow"))).rejects.toMatchObject({ code: "CONFLICT" });
    expect(tools).toHaveLength(2);
});
