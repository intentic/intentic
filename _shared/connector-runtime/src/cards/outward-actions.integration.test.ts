import { mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { digestOf, type OutwardKind, outwardActions } from "./outward-actions.js";

// One card kind stood in for: letters sent through a postbox. The owner's rule is the daemon's, so this carries out
// what it allows, refuses what it denies, and keeps what it holds until `perform` is handed the digest a person approved.

interface Letter {
    readonly card: string;
    readonly from: string;
    readonly to: string;
    readonly text: string;
}
interface Postbox {
    readonly id: string;
    readonly from: string;
}
type Verdict = { verdict: "allow" } | { verdict: "deny"; reason: string } | { verdict: "hold"; reason: string; approvalId?: string };

class Undeliverable extends Error {}

const letter: Letter = { card: "office", from: "me", to: "someone", text: "Treść" };
const box: Postbox = { id: "office", from: "me" };

let dir = "";
beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "outward-"));
});
afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
});

interface World {
    verdict: Verdict;
    connection: { from: string } | "gone" | "unreachable";
    failure: Error | undefined;
    recording: boolean;
}

const harness = (over: Partial<World> = {}) => {
    const world: World = { verdict: { verdict: "allow" }, connection: { from: "me" }, failure: undefined, recording: true, ...over };
    const asks: Record<string, unknown>[] = [];
    const outcomes: Record<string, unknown>[] = [];
    const sent: Letter[] = [];
    const logs: string[] = [];
    const capabilities = {
        outwardAction: async (ask: Record<string, unknown>) => {
            asks.push(ask);
            return world.verdict;
        },
        outwardActionOutcome: async (row: Record<string, unknown>) => {
            if (!world.recording) {
                throw new Error("the log is full");
            }
            outcomes.push(row);
            return { ok: true } as const;
        },
        connection: async ({ id }: { id: string }) => {
            if (world.connection === "gone" || world.connection === "unreachable") {
                throw Object.assign(new Error("no answer"), world.connection === "gone" ? { status: 404 } : {});
            }
            return { id, kind: "cli", config: world.connection };
        },
    };
    const kind: OutwardKind<Postbox, Letter, string> = {
        row: ({ card, to, text }) => ({ id: card, action: "letter.send", endpoint: "/post", channel: to, content: text }),
        draft: ({ to, text }) => ({ summary: `Letter to ${to}`, details: text }),
        cardOf: (id, config) => ({ id, from: config["from"] ?? "" }),
        refusal: (held, card) => (held.from === card.from ? undefined : `this postbox now sends as ${card.from}`),
        carryOut: async (held) => {
            if (world.failure !== undefined) {
                throw world.failure;
            }
            sent.push({ card: held.card, from: held.from, to: held.to, text: held.text });
            return `letter ${sent.length}`;
        },
        reachedNothing: (error) => error instanceof Undeliverable,
        told: (_held, result) => result,
    };
    // SAFETY: the three daemon calls the module makes, the log and the state directory are all it reads of the api.
    const api = { stateDir: dir, log: (line: string) => logs.push(line), daemon: { rpc: { capabilities } } } as unknown as Parameters<typeof outwardActions>[0];
    return { world, asks, outcomes, sent, logs, actions: outwardActions(api, kind) };
};

const heldNames = async (): Promise<string[]> => await readdir(join(dir, "held")).catch(() => []);
const digestIn = (ask: Record<string, unknown> | undefined): string => (ask?.["hold"] as { digest: string }).digest;

test("an allowed act goes out once and is recorded for its conversation; nothing stays held", async () => {
    const { actions, asks, outcomes, sent } = harness();
    expect(await actions.act(letter, box, "conv-1")).toEqual({ held: false, result: "letter 1" });
    expect(sent).toEqual([letter]);
    const row = { id: "office", action: "letter.send", endpoint: "/post", channel: "someone", content: "Treść", conversationId: "conv-1" };
    expect(asks).toEqual([{ ...row, hold: { summary: "Letter to someone", details: "Treść", digest: expect.stringMatching(/^[0-9a-f]{64}$/) } }]);
    expect(outcomes).toEqual([{ ...row, outcome: "ok" }]);
    expect(await heldNames()).toEqual([]);
});

test("a denied act is refused with the rule's reason and never carried out", async () => {
    const { actions, sent, outcomes } = harness({ verdict: { verdict: "deny", reason: "refused by the action rules" } });
    await expect(actions.act(letter, box, "conv-1")).rejects.toThrow("refused by the action rules");
    expect(sent).toEqual([]);
    expect(outcomes).toEqual([]);
    expect(await heldNames()).toEqual([]);
});

test("a hold the sandbox drafted no approval for is said to have sent nothing", async () => {
    const { actions, sent } = harness({ verdict: { verdict: "hold", reason: "requires approval" } });
    await expect(actions.act(letter, box, undefined)).rejects.toThrow("nothing was sent");
    expect(sent).toEqual([]);
    expect(await heldNames()).toEqual([]);
});

test("a held act waits under its digest, readable by the backend alone, and goes out only through the yes, once", async () => {
    const { actions, asks, outcomes, sent, world } = harness({ verdict: { verdict: "hold", reason: "requires approval", approvalId: "post-1" } });
    expect(await actions.act(letter, box, "conv-1")).toEqual({ held: true, approvalId: "post-1", reason: "requires approval" });
    expect(sent).toEqual([]);
    const digest = digestIn(asks[0]);
    expect(await heldNames()).toEqual([`${digest}.json`]);
    const file = join(dir, "held", `${digest}.json`);
    expect(digestOf(await readFile(file, "utf8"))).toBe(digest);
    expect((await stat(file)).mode & 0o777).toBe(0o600);

    world.verdict = { verdict: "hold", reason: "held, and now approved" };
    expect(await actions.perform({ digest })).toEqual({ outcome: "done", result: "letter 1" });
    expect(sent).toEqual([letter]);
    // Asked again without a draft, so nothing is drafted twice, and for no conversation.
    expect(asks[1]).toEqual({ id: "office", action: "letter.send", endpoint: "/post", channel: "someone", content: "Treść" });
    expect(outcomes.map((row) => row["outcome"])).toEqual(["ok"]);
    expect(await heldNames()).toEqual([]);
    expect(await actions.perform({ digest })).toMatchObject({ outcome: "refused", error: expect.stringContaining("nothing is held") });
    expect(sent).toHaveLength(1);
});

test("the same act proposed twice is two approvals, and one yes leaves the other waiting", async () => {
    const { actions, asks } = harness({ verdict: { verdict: "hold", reason: "requires approval", approvalId: "post-1" } });
    await actions.act(letter, box, "conv-1");
    await actions.act(letter, box, "conv-1");
    const [first, second] = [digestIn(asks[0]), digestIn(asks[1])];
    expect(first).not.toBe(second);
    await actions.perform({ digest: first });
    expect(await heldNames()).toEqual([`${second}.json`]);
});

test("what is held is refused when it was edited, when a rule now denies it, and when its card changed, is gone or cannot be read", async () => {
    const { actions, asks, sent, world } = harness({ verdict: { verdict: "hold", reason: "requires approval", approvalId: "post-1" } });
    await actions.act(letter, box, "conv-1");
    const digest = digestIn(asks[0]);
    const file = join(dir, "held", `${digest}.json`);
    const kept = await readFile(file, "utf8");
    await writeFile(file, kept.replace("someone", "someone-else"));
    expect(await actions.perform({ digest })).toEqual({ outcome: "refused", error: "what is held no longer matches what was approved, so nothing was sent" });
    await writeFile(file, kept);
    world.verdict = { verdict: "deny", reason: "refused by the action rules" };
    expect(await actions.perform({ digest })).toEqual({ outcome: "refused", error: "refused by the action rules" });
    world.verdict = { verdict: "allow" };
    world.connection = { from: "other" };
    expect(await actions.perform({ digest })).toEqual({ outcome: "refused", error: "this postbox now sends as other" });
    world.connection = "gone";
    expect(await actions.perform({ digest })).toMatchObject({ outcome: "refused", error: expect.stringContaining("is gone") });
    world.connection = "unreachable";
    expect(await actions.perform({ digest })).toMatchObject({ outcome: "refused", error: expect.stringContaining("could not be asked") });
    expect(sent).toEqual([]);
    expect(await actions.perform({ digest: "../../etc/passwd" })).toMatchObject({ outcome: "refused" });
});

test("a failure that reached nobody may be approved again; any other stays held and is never repeated by itself", async () => {
    const { actions, asks, outcomes, world } = harness({ verdict: { verdict: "hold", reason: "requires approval", approvalId: "post-1" } });
    await actions.act(letter, box, "conv-1");
    const digest = digestIn(asks[0]);
    world.failure = new Undeliverable("no such address");
    expect(await actions.perform({ digest })).toEqual({ outcome: "refused", error: "no such address" });
    world.failure = new Error("the line dropped");
    expect(await actions.perform({ digest })).toEqual({ outcome: "uncertain", error: "the line dropped" });
    expect(outcomes).toMatchObject([
        { outcome: "error", error: "no such address" },
        { outcome: "error", error: "the line dropped" },
    ]);
    expect(await heldNames()).toEqual([`${digest}.json`]);
});

test("an Activity row that could not be written never fails an act that went out", async () => {
    const { actions, logs, sent } = harness({ recording: false });
    expect(await actions.act(letter, box, "conv-1")).toEqual({ held: false, result: "letter 1" });
    expect(sent).toHaveLength(1);
    expect(logs).toEqual([expect.stringContaining("was not recorded: the log is full")]);
});

test("a text longer than an approval holds is cut with a note, never refused by the daemon", async () => {
    const { actions, asks } = harness();
    await actions.act({ ...letter, text: "x".repeat(200_000), to: "y".repeat(900) }, box, "conv-1");
    const hold = asks[0]?.["hold"] as { summary: string; details: string };
    expect(hold.summary).toHaveLength(200);
    expect(hold.details).toHaveLength(64 * 1024);
    expect(hold.details).toContain("the whole text is 200000 characters");
    expect(String(asks[0]?.["channel"])).toHaveLength(500);
    expect(String(asks[0]?.["content"])).toHaveLength(64 * 1024);
});
