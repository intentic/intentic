import { chmod, readFile, rm, symlink } from "node:fs/promises";
import { join } from "node:path";
import type { DevicePairing } from "@intentic/sandbox-contract/schemas/devices";
import type { LandingDelivery, ProjectDelivery, ProjectDeliveryResult } from "@intentic/sandbox-contract/schemas/project-delivery";
import { ORPCError } from "@orpc/server";
import type { PersistedAgent } from "../../registry/agents-store.js";
import { isolatedAgent } from "../../registry/agents-store.testing.js";
import { createProjectDelivery, deliveryOf, type OwedDelivery, projectDeliveriesDocument } from "../project-delivery.js";
import { commitAll, commitFiles, type Files, logger, read, sh, tempDir, write } from "./land-workspace.testing.js";

// A land into a project sandbox's folder reaches the folder on the computer through its machine agent. The repository and
// the queue file are real; the machine is a stand-in answering `deliverProject` as it is told to.

const PROJECT = "my-app";
const HOST = "ada-laptop";
const FOLDER = "/home/ada/my-app";
const PAIRING: DevicePairing = { sandboxId: "sandbox-abc123def456-intentic-dev", mode: "sync", localDir: FOLDER, remoteDir: `/work/${PROJECT}`, deliver: "auto" };
// Bytes no text decoding survives: a NUL, a lone continuation byte, a high byte.
const BINARY_BEFORE = Buffer.from([0x00, 0x80, 0xff, 0x10]);
const BINARY_AFTER = Buffer.from([0x00, 0x80, 0xff, 0x11, 0xfe]);
const b64 = (text: string | Buffer): string => Buffer.from(text).toString("base64");

const repository = async (files: Files) => {
    const base = await tempDir();
    const dir = join(base, "work", PROJECT);
    await write(dir, files);
    await sh(dir, "init", "-q", "-b", "main");
    return { base, dir, from: await commitAll(dir) };
};
const PLAIN: Files = { "mod.txt": "one\n", "gone.txt": "bye\n" };

test("a land's change is read off git whole: added, modified, deleted, executable and binary files, links held back", async () => {
    const { dir } = await repository({ ...PLAIN, "run.sh": "echo hi\n", "bin.dat": BINARY_BEFORE });
    await symlink("mod.txt", join(dir, "link"));
    const from = await commitAll(dir);
    await rm(join(dir, "gone.txt"));
    await chmod(join(dir, "run.sh"), 0o755);
    await rm(join(dir, "link"));
    await symlink("new.txt", join(dir, "link"));
    const tip = await commitFiles(dir, { "mod.txt": "one\ntwo\n", "new.txt": "fresh\n", "bin.dat": BINARY_AFTER });

    expect(await deliveryOf(dir, from, tip)).toEqual({
        tooLarge: false,
        files: [
            { path: "bin.dat", kind: "modified", base: b64(BINARY_BEFORE), next: b64(BINARY_AFTER) },
            { path: "gone.txt", kind: "deleted", base: b64("bye\n"), next: null },
            { path: "mod.txt", kind: "modified", base: b64("one\n"), next: b64("one\ntwo\n") },
            { path: "new.txt", kind: "added", base: null, next: b64("fresh\n") },
            { path: "run.sh", kind: "modified", base: b64("echo hi\n"), next: b64("echo hi\n"), executable: true },
        ],
        // The folder decides what stands where a link is: nothing is sent, and the path is named.
        kept: [{ path: "link", reason: "link" }],
    });
});

interface Machine {
    online: boolean;
    pairings: DevicePairing[];
    answer: (input: ProjectDelivery) => Partial<ProjectDeliveryResult> | Promise<Partial<ProjectDeliveryResult>>;
}

// The daemon around delivery: one conversation, one machine, and what reached the card. `features` is what the machine's
// agent advertises, `maxBytes` the ceiling on one delivery.
const delivering = async (overrides: Partial<Machine> = {}, { features = ["project-delivery"], maxBytes }: { features?: string[]; maxBytes?: number } = {}) => {
    const { base, dir, from } = await repository(PLAIN);
    const machine: Machine = { online: true, pairings: [PAIRING], answer: () => ({}), ...overrides };
    const asked: ProjectDelivery[] = [];
    const recorded: LandingDelivery[] = [];
    const treeChanges: string[] = [];
    let entry: PersistedAgent = isolatedAgent([]);
    let hostsChanged = (): void => {};
    const client = {
        deliverProject: async (input: ProjectDelivery): Promise<ProjectDeliveryResult> => {
            asked.push(input);
            return { point: "rp-1", folder: FOLDER, applied: [], merged: [], already: [], conflicts: [], ...(await machine.answer(input)) };
        },
    };
    const delivery = createProjectDelivery(
        {
            agents: { entry: () => entry, recordDelivery: async (_id, said) => void recorded.push(said) },
            agentWorktrees: { mainDir: (name) => join(base, "work", name), withRepoLock: async (_repo, task) => await task() },
            events: { publish: (name) => void treeChanges.push(name), subscribe: () => () => undefined },
            hostHub: {
                known: () => [HOST],
                connected: () => (machine.online ? [HOST] : []),
                online: () => machine.online,
                state: () => ({ facts: { os: "linux", arch: "x64", shell: "bash", home: "/home/ada", roots: ["/home/ada"], features } }),
                client: () => (machine.online ? client : undefined),
            },
            logger,
            deviceReports: async () => [],
            historyRoot: join(base, "history"),
            publicUrl: "https://sandbox-abc123def456.intentic.dev",
            platformId: undefined,
            pairingsOf: async () => machine.pairings,
            hostsChanged: (listener) => {
                hostsChanged = listener;
                return () => void (hostsChanged = () => {});
            },
        },
        maxBytes === undefined ? {} : { maxBytes },
    );
    let landedTip = from;
    // One more land of the conversation, committed in the sandbox's copy as the land's own files.
    const land = async (files: Files = { "mod.txt": "one\ntwo\n" }): Promise<{ from: string; tip: string }> => {
        const start = landedTip;
        landedTip = await commitFiles(dir, files);
        entry = isolatedAgent([{ repo: PROJECT, base: start, landedTip }]);
        delivery.landed({ event: "agent.landed", agentId: "c1", title: "Count to two", branch: "agent/c1", outcome: "landed", repos: [{ repo: PROJECT, from: start, dir: "" }] });
        await delivery.settled();
        return { from: start, tip: landedTip };
    };
    // SAFETY: the file is the delivery's own, written through its document's schema.
    const queue = async (): Promise<OwedDelivery[]> =>
        (JSON.parse(await readFile(join(base, "history", projectDeliveriesDocument.path), "utf8").catch(() => '{"queue":[]}')) as { queue: OwedDelivery[] }).queue;
    return { base, dir, machine, asked, recorded, treeChanges, delivery, land, queue, announceHosts: () => hostsChanged() };
};
const sentPaths = (delivery: ProjectDelivery | undefined): string[] | undefined => delivery?.files.map((file) => file.path);

test("the machine's merges land in the sandbox's copy too, and the card says what was kept out", async () => {
    const { dir, machine, asked, recorded, treeChanges, land, queue } = await delivering({
        answer: () => ({ applied: ["new.txt"], merged: [{ path: "mod.txt", content: b64("zero\none\ntwo\n") }], conflicts: [{ path: "bin.dat", reason: "edited" }] }),
    });
    await land({ "mod.txt": "one\ntwo\n", "new.txt": "fresh\n", "bin.dat": BINARY_AFTER });
    expect(asked).toEqual([{ remoteDir: `/work/${PROJECT}`, landing: { agentId: "c1", title: "Count to two" }, files: expect.any(Array) }]);
    expect(sentPaths(asked[0])).toEqual(["bin.dat", "mod.txt", "new.txt"]);
    // Both copies hold the merged bytes now.
    expect(await read(dir, "mod.txt")).toBe("zero\none\ntwo\n");
    expect(treeChanges).toEqual(["tree.changed"]);
    const said = { at: expect.any(Number), project: PROJECT, folder: FOLDER, point: "rp-1" };
    expect(recorded).toEqual([{ ...said, state: "partial", applied: 2, conflicts: [{ path: "bin.dat", reason: "edited" }] }]);

    machine.answer = () => ({ applied: ["later.txt"] });
    await land({ "later.txt": "later\n" });
    expect(recorded[1]).toEqual({ ...said, state: "delivered", applied: 1, conflicts: [] });
    expect(await queue()).toEqual([]);
});

// Left there, the folder's own sync would bring the undone work into the sandbox again.
test("undone work leaves the folder too", async () => {
    const { dir, asked, delivery, land } = await delivering();
    const { tip } = await land({ "mod.txt": "one\ntwo\n", "new.txt": "fresh\n" });
    await sh(dir, "revert", "--no-edit", tip);
    delivery.reversed({ conversationId: "c1", title: "Count to two", repos: [{ repo: PROJECT, from: tip, tip: await sh(dir, "rev-parse", "HEAD") }] });
    await delivery.settled();
    // From what the folder was last given, to what stood there before the land.
    expect(asked[1]?.files).toEqual([
        { path: "mod.txt", kind: "modified", base: b64("one\ntwo\n"), next: b64("one\n") },
        { path: "new.txt", kind: "deleted", base: b64("fresh\n"), next: null },
    ]);
});

// The merge is of what this land wrote: a later land that rewrote the file here meanwhile is not undone. And the machine
// answers about the files it was sent, it does not choose where this writes.
test("a merge is not written over a later land's file, nor outside the files the machine was sent", async () => {
    const { base, dir, machine, treeChanges, land } = await delivering();
    const config = await read(dir, ".git/config");
    machine.answer = async () => {
        await commitFiles(dir, { "mod.txt": "a later land\n" });
        return { merged: ["mod.txt", "../escape.txt", ".git/config", "gone.txt"].map((path) => ({ path, content: b64("merged") })) };
    };
    await land();
    expect([await read(dir, "mod.txt"), await read(dir, "gone.txt"), await read(dir, ".git/config")]).toEqual(["a later land\n", "bye\n", config]);
    await expect(read(join(base, "work"), "escape.txt")).rejects.toThrow();
    expect(treeChanges).toEqual([]);
});

test("a computer that is away gets the land the moment it connects; until then the card says it waits, once", async () => {
    const { machine, asked, recorded, delivery, land, queue, announceHosts } = await delivering({ online: false });
    const called = Promise.withResolvers<void>();
    machine.answer = () => {
        called.resolve();
        return {};
    };
    const stop = delivery.start();
    const { from, tip } = await land();
    await delivery.retry();
    expect(asked).toEqual([]);
    expect(recorded).toEqual([{ state: "waiting", at: expect.any(Number), project: PROJECT, folder: FOLDER, applied: 0, conflicts: [], reason: expect.stringContaining("not connected") }]);
    expect(await queue()).toEqual([{ agentId: "c1", project: PROJECT, from, tip, title: "Count to two", queuedAt: expect.any(Number) }]);

    machine.online = true;
    // The timed look is a minute away; only the announcement can ask the machine this soon.
    announceHosts();
    await called.promise;
    await delivery.settled();
    expect([asked.length, recorded.length, recorded[1]?.state, await queue()]).toEqual([1, 2, "delivered", []]);
    stop();
});

test("a later land of the same conversation carries the one still waiting: one delivery from the first start", async () => {
    const { machine, asked, delivery, land, queue } = await delivering({ online: false });
    const first = await land();
    const later = await land({ "later.txt": "later\n" });
    expect(await queue()).toEqual([expect.objectContaining({ from: first.from, tip: later.tip })]);
    machine.online = true;
    await delivery.retry();
    expect(asked.map(sentPaths)).toEqual([["later.txt", "mod.txt"]]);
    expect(await queue()).toEqual([]);
});

test("a waiting land whose folder was detached since says so instead of waiting for good", async () => {
    const { machine, recorded, delivery, land, queue } = await delivering({ online: false });
    await land();
    Object.assign(machine, { online: true, pairings: [] });
    await delivery.retry();
    expect(recorded.map(({ state }) => state)).toEqual(["waiting", "failed"]);
    expect(await queue()).toEqual([]);
});

interface Refusal {
    readonly why: string;
    readonly machine?: Parameters<typeof delivering>[0];
    readonly options?: Parameters<typeof delivering>[1];
    readonly asks: number;
    readonly waits: number;
    readonly says?: object;
}
const refuse = (): never => {
    throw new ORPCError("FORBIDDEN", { message: "That folder does not take deliveries." });
};
test.each<Refusal>([
    { why: "a computer whose agent cannot deliver yet waits like one that is away", options: { features: [] }, asks: 0, waits: 1, says: { state: "waiting", reason: expect.stringContaining("too old") } },
    { why: "the folder's own machine refusing reads as failed, in its words", machine: { answer: refuse }, asks: 1, waits: 0, says: { state: "failed", reason: "That folder does not take deliveries." } },
    { why: "a land too large for one call sends nothing", options: { maxBytes: 8 }, asks: 0, waits: 0, says: { state: "too-large", applied: 0 } },
    { why: "a folder of another sandbox is no delivery", machine: { pairings: [{ ...PAIRING, sandboxId: "sandbox-999999999999-intentic-dev" }] }, asks: 0, waits: 0 },
    { why: "a folder synced by hand is no delivery", machine: { pairings: [{ ...PAIRING, deliver: "off" as const }] }, asks: 0, waits: 0 },
])("$why", async ({ machine, options, asks, waits, says }) => {
    const { asked, recorded, land, queue } = await delivering(machine, options);
    await land();
    expect([asked.length, (await queue()).length]).toEqual([asks, waits]);
    expect(recorded).toEqual(says === undefined ? [] : [expect.objectContaining({ folder: FOLDER, ...says })]);
});
