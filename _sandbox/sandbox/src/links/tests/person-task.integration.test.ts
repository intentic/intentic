import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mintSandboxPass, ROUTE_SECRET_HEADER, SANDBOX_PASS_HEADER } from "@intentic/sandbox-contract/sandbox-pass";
import { type LinkTask, LinkTaskStatusSchema } from "@intentic/sandbox-contract/schemas/links";
import { Hono } from "hono";
import type { AppEnv } from "../../app-env.js";
import { createRouteAdmission } from "../../account-routing/admit-route.js";
import { filePairingsStore } from "../../account-routing/pairings-store.js";
import { plantPairing } from "../../account-routing/pairings.testing.js";
import type { Caller } from "../../auth/auth.js";
import { memoryFleet } from "../../conversations/registry/agents-registry.testing.js";
import { memoryMembersStore } from "../../harness/route-stores.testing.js";
import { opt } from "../../opt.js";
import type { Said } from "../../seams/turn-starter.js";
import { memoryStartWindow } from "../../store/start-window.testing.js";
import { type LinkTaskDeps, noteLinkTurnSettled, startUnstartedTasks } from "../link-tasks.js";
import { routeOriginOf } from "../person-task.routes.js";
import { filePersonTasks, personTasksDocument, routeOriginAtBoot, routeOriginId } from "../person-tasks-store.js";
import { taskDoorsOf } from "../task-doors.js";

// The `/account/task` doors a sandbox from before contacts still hands work through, over their real admission: the task
// runs as the person (their owner, their fence, drawn as the asking sandbox's words), its status and report are read back
// there, someone below the floor or not paired starts nothing, and a restart starts what was filed, once.

const quiet = { info: () => undefined, warn: () => undefined };
const DEV = "dddddddddddd";
const OPS = "aaaaaaaaaaaa";
const ADA = "ada@acme.test";
const GUS = "gus@acme.test";

const { privateKey, publicKey } = generateKeyPairSync("ed25519", {
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
});

const ROSTER = {
    [ADA]: { email: ADA, name: "Ada", tier: "collaborator", agents: "run", areas: ["web"] },
    [GUS]: { email: GUS, tier: "guest", agents: "chat" },
} as const satisfies Readonly<Record<string, Caller>>;
const onRoster = (email: string): Caller | undefined => Object.entries(ROSTER).find(([held]) => held === email.toLowerCase())?.[1];

const depsOver = (history: string) => {
    const said: Said[] = [];
    const deps: LinkTaskDeps = {
        links: filePersonTasks(join(history, personTasksDocument.path)),
        conversations: memoryFleet().conversations,
        starts: memoryStartWindow(),
        notify: () => undefined,
        logger: quiet,
        turns: {
            say: async (words) => {
                said.push(words);
                return { delivered: "started", run: `run-${said.length}` };
            },
            reply: async () => "settled",
            stop: async () => ({ stopped: true }),
        },
    };
    return { deps, said };
};

// The taking sandbox's doors, and a request at one as the asking sandbox routing `person`, paired or not.
const opsSandbox = async () => {
    const history = mkdtempSync(join(tmpdir(), "ops-"));
    const { deps, said } = depsOver(history);
    const admit = createRouteAdmission({
        identityKey: async () => publicKey,
        self: OPS,
        roster: async () => ({ callerOf: onRoster }),
        pairings: () => filePairingsStore(history),
    });
    const doors = taskDoorsOf(deps, routeOriginOf(admit), "no such task");
    const app = new Hono<AppEnv>();
    app.post("/account/task", doors.ask);
    app.get("/account/task/:id", doors.status);
    app.post("/account/task/:id/messages", doors.message);
    const secrets = new Map([
        [ADA, await plantPairing(history, { from: DEV, fromName: "dev", person: ADA })],
        [GUS, await plantPairing(history, { from: DEV, fromName: "dev", person: GUS })],
    ]);
    const call = async (person: string, method: "GET" | "POST", path: string, body?: LinkTask | { readonly message: string }, secret = secrets.get(person) ?? "") => {
        const pass = mintSandboxPass(privateKey, { from: DEV, fromName: "dev", to: OPS, scope: "task", person, issuedAtMs: Date.now() });
        const headers = { [SANDBOX_PASS_HEADER]: pass, [ROUTE_SECRET_HEADER]: secret, "content-type": "application/json" };
        const response = await app.request(path, { method, headers, ...opt("body", body === undefined ? undefined : JSON.stringify(body)) });
        return { status: response.status, body: (await response.json()) as unknown };
    };
    return { history, deps, said, call };
};

const task = (requestId: string, words: string, hops = 0): LinkTask => ({ requestId, task: words, hops });

test("a task runs as the person, and its report and follow-ups go over the same doors", async () => {
    const { deps, said, call } = await opsSandbox();
    const asked = await call(ADA, "POST", "/account/task", task("linked-1", "What is the p99 on the checkout API?"));
    expect(asked.status).toBe(200);
    const { conversationId } = LinkTaskStatusSchema.parse(asked.body);
    expect(conversationId.startsWith("route-")).toBe(true);
    // The person's: their owner row, their fence, held for a maintainer since a collaborator does not land, and drawn
    // as the asking sandbox's words.
    expect(said[0]?.turn).toMatchObject({
        owner: { email: ADA, name: "Ada" },
        areas: ["web"],
        unattended: true,
        isolated: true,
        conversationAutoLand: false,
        speaker: { kind: "program", token: `dev for ${ADA}` },
    });
    expect(said[0]?.turn.runAs).toBeUndefined();
    expect(said[0]?.turn.prompt).toContain(`You work for ${ADA} here`);
    expect(said[0]).toMatchObject({ voice: "agent", outside: `the sandbox "dev", acting for ${ADA}` });
    // Asked again under its id (its answer was lost): the same task, nothing started twice.
    expect((await call(ADA, "POST", "/account/task", task("linked-1", "What is the p99 on the checkout API?"))).body).toMatchObject({ conversationId });
    expect(said).toHaveLength(1);

    await noteLinkTurnSettled(deps, { conversationId, run: "run-1", actor: undefined, speaker: undefined, failure: undefined, closing: "p99 is 210ms." });
    expect(await call(ADA, "GET", `/account/task/${conversationId}`)).toMatchObject({ status: 200, body: { state: "finished", report: "p99 is 210ms." } });
    // Another person from the same sandbox reaches none of it.
    expect((await call(GUS, "GET", `/account/task/${conversationId}`)).status).toBe(403);

    expect((await call(ADA, "POST", `/account/task/${conversationId}/messages`, { message: "And the p50?" })).status).toBe(200);
    expect(said[1]?.turn).toMatchObject({ conversationId, owner: { email: ADA } });
});

test("a person below the task floor, one not paired, and a task handed on too often start nothing", async () => {
    const { said, call } = await opsSandbox();
    expect(await call(GUS, "POST", "/account/task", task("linked-1", "Check the build."))).toMatchObject({
        status: 403,
        body: { code: "floor", error: expect.stringContaining("may not task here: not open to a guest member") },
    });
    expect(await call(ADA, "POST", "/account/task", task("linked-1", "Check the build."), "not-the-secret")).toMatchObject({ status: 403, body: { code: "pairing" } });
    expect((await call(ADA, "POST", "/account/task", task("linked-1", "Round again.", 2))).status).toBe(409);
    expect(said).toEqual([]);
});

test("a task filed but never started before its restart starts at boot, once, as the person; one whose person has gone fails", async () => {
    const { deps, said } = depsOver(mkdtempSync(join(tmpdir(), "ops-")));
    const origin = { id: routeOriginId(DEV, ADA), label: "dev" };
    await deps.links.addTask(origin, { requestId: "linked-boot", conversationId: "route-otter-kmpq", task: "Count them.", hops: 0, held: false });
    const gone = routeOriginId(DEV, "eve@acme.test");
    await deps.links.addTask({ id: gone, label: "dev" }, { requestId: "linked-gone", conversationId: "route-heron-wxyz", task: "Count them.", hops: 0, held: false });
    const originOf = routeOriginAtBoot(() => ({ members: memoryMembersStore([{ email: ADA, tier: "collaborator", areas: ["web"] }]), ownerEmail: async () => "owner@acme.test" }));
    expect(await startUnstartedTasks(deps, originOf)).toBe(1);
    expect(said).toMatchObject([{ turn: { conversationId: "route-otter-kmpq", messageId: "route-linked-boot", owner: { email: ADA }, areas: ["web"] }, outside: `the sandbox "dev", acting for ${ADA}` }]);
    expect(await deps.links.task(gone, { requestId: "linked-gone" })).toMatchObject({ state: "failed", error: "It could not start here: eve@acme.test is no longer a member of this sandbox." });
    // Started and its words forgotten: a second boot starts nothing.
    expect(await startUnstartedTasks(deps, originOf)).toBe(0);
});
