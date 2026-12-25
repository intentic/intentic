import { mkdtempSync, readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { repoRoot } from "@intentic/constants/node";
import type { ApprovedActionOutcome } from "@intentic/extension-api/runtime";
import { ExtensionManifestSchema } from "@intentic/extension-manifest";
import {
    type ActionApprovalSummary,
    ActionApprovalSummarySchema,
    type ApprovalSummary,
    type PostApprovalSummary,
} from "@intentic/sandbox-contract/schemas/approvals";
import { isApprovalRun } from "@intentic/sandbox-contract/policy/approvals-execution";
import type { Services } from "../composition.js";
import type { InstalledExtension } from "../capabilities/extension-inventory/installed-extensions.js";
import { recordApproval, type SpentApproval } from "./approval-decisions.js";
import type { PublishedPost } from "./approval-performers.js";

// Tests when the executor wakes and which door each item goes through, both decided from the queue on disk, and that
// an item runs only on the owner's yes as the approve route records it. The fake store below behaves like the real one
// (read, write, read back), the ledger of yeses is the real one on a temp history volume, and who publishes a post is read
// off the in-repo extensions' real manifests; only the doors themselves are stubbed.

const startTurn = jest.fn(async () => undefined);
// The publishing extension's backend door: what a post on a platform whose card declares `channel.publish` is handed to
// once its yes is spent (the Discord bot's, from the discord manifest). Whether a post goes there at all, how often and
// with which yes, is under test; what the backend does with it is the discord extension's own suite.
const publishByExtension = jest.fn(
    async (_services: Services, _extension: string, _post: PublishedPost, _yes: SpentApproval): Promise<ApprovedActionOutcome> => ({
        outcome: "done",
        result: "https://discord.com/channels/1/2/3",
    }),
);

// The extension's backend door: what an action naming a `performer` is handed to once its yes is spent. Whether it is
// asked at all, how often, and with which yes, is what the performer tests below are about.
const performByExtension = jest.fn(
    async (_services: Services, _item: ActionApprovalSummary, _yes: SpentApproval): Promise<ApprovedActionOutcome> => ({ outcome: "done", result: "RPW/12/2026" }),
);

jest.doMock("../seams/runtime-feed.js", () => ({ publishRuntimeChange: jest.fn() }));
// The enabled extensions as the daemon lists them: the in-repo discord and social extensions, as their manifests are.
const inRepo = (name: string): InstalledExtension => {
    const dir = join(repoRoot(import.meta.url), "_extensions", name);
    const manifest = ExtensionManifestSchema.parse(JSON.parse(readFileSync(join(dir, "intentic-extension.json"), "utf8")));
    // SAFETY: the fields the executor's post channels read (id, manifest, enabled); the rest of an inventory row is not read.
    return { id: `intentic.${name}`, dir, manifest, source: "builtin", enabled: true } as InstalledExtension;
};
const enabled = { extensions: [inRepo("discord"), inRepo("social")] };
jest.doMock("../capabilities/contributions.js", () => ({ cachedEnabledExtensions: async () => enabled.extensions }));
jest.doMock("./approval-performers.js", () => ({
    performApprovedAction: (services: Services, item: ActionApprovalSummary, yes: SpentApproval) => performByExtension(services, item, yes),
    publishApprovedPost: (services: Services, extension: string, item: PublishedPost, yes: SpentApproval) => publishByExtension(services, extension, item, yes),
}));

const { createApprovalsExecutor, nextDueAt } = await import("./approvals-executor.js");

const NOW = 1_700_000_000_000;

// `actsAs` defaults on since a browser post with no role is its own failure case, tested separately below.
const post = (overrides: Partial<PostApprovalSummary> & { id: string }): PostApprovalSummary => ({
    kind: "post",
    platform: "reddit",
    actsAs: "poster",
    content: "hello",
    status: "proposed",
    ...overrides,
});

const action = (overrides: Partial<ActionApprovalSummary> & { id: string }): ActionApprovalSummary => ({
    kind: "action",
    summary: "Book the hotel",
    instructions: "Open booking.com and book the Adlon for 12–14 March.",
    status: "approved",
    scheduledAt: NOW - 1,
    ...overrides,
});

// The argument to a TurnStarter start: the whole request.
const turnOf = (call: number): { prompt: string; actsAs?: string; conversationId: string; title?: string } =>
    (startTurn.mock.calls[call] as unknown as [{ prompt: string; actsAs?: string; conversationId: string; title?: string }])[0];

// A store that behaves like the file one: upsert replaces by id, list returns what is there now. Every item seeded as
// approved was approved the way the owner approves, its yes recorded as the route records it; `rows` is the workspace
// directory a turn writes behind the owner's back.
const servicesWith = async (...seed: ApprovalSummary[]) => {
    const rows = new Map(seed.map((entry) => [entry.id, entry]));
    const started: { prompt: string }[] = [];
    const conversationsAt = new Map<string, unknown>();
    const roots = { historyRoot: mkdtempSync(join(tmpdir(), "approvals-history-")), workspaceRoot: mkdtempSync(join(tmpdir(), "approvals-work-")) };
    await Promise.all(seed.filter((entry) => entry.status === "approved").map((entry) => recordApproval(roots, entry, "owner@example.com")));
    return {
        config: { historyRoot: roots.historyRoot },
        workspace: { root: roots.workspaceRoot },
        roots,
        approvals: {
            list: async () => ({ approvals: [...rows.values()], invalid: [] }),
            upsert: async (entry: ApprovalSummary) => void rows.set(entry.id, entry),
            remove: async (id: string) => rows.delete(id),
        },
        // The cast the executor checks `actsAs` against: the default face plus the ones the multi-role tests use.
        roles: {
            list: async () => [
                { id: "poster", capabilities: [] },
                { id: "alice", capabilities: [] },
                { id: "bob", capabilities: [] },
                { id: "travel", capabilities: [] },
            ],
        },
        logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn() },
        audit: { record: jest.fn() },
        // The detached start is the one door a turn goes through; `started` keeps this suite's own, since an earlier
        // test's executor re-arms on the real clock and may start a turn of its own while a later test runs.
        turns: {
            start: (...args: unknown[]) => {
                started.push(args[0] as { prompt: string });
                return startTurn(...(args as []));
            },
        },
        // What each run's conversation is doing, as its actor says: none here has one but those a test puts there.
        conversations: { state: (id: string) => conversationsAt.get(id) },
        conversationsAt,
        rows,
        started,
    } as unknown as Services & {
        conversationsAt: Map<string, unknown>;
        rows: Map<string, ApprovalSummary>;
        roots: { historyRoot: string; workspaceRoot: string };
        started: { prompt: string }[];
    };
};

// What this suite's services handed the publishing backend, whatever another test's executor hands meanwhile.
const sentBy = (services: object): unknown[][] => publishByExtension.mock.calls.filter(([via]) => via === services);

beforeEach(() => {
    startTurn.mockClear();
    publishByExtension.mockClear();
    enabled.extensions = [inRepo("discord"), inRepo("social")];
    performByExtension.mockClear();
});

test("the next wake is the soonest approved item, and there is none when nothing is approved", () => {
    expect(nextDueAt([post({ id: "a" }), post({ id: "b", status: "done" })], NOW)).toBeUndefined();
    expect(nextDueAt([post({ id: "a", status: "approved", scheduledAt: NOW + 5_000 })], NOW)).toBe(NOW + 5_000);
    // Soonest wins; anything already past due answers `now`, so a stale queue fires on the next arm, not later.
    expect(
        nextDueAt(
            [post({ id: "a", status: "approved", scheduledAt: NOW + 5_000 }), post({ id: "b", status: "approved", scheduledAt: NOW - 60_000 })],
            NOW,
        ),
    ).toBe(NOW);
    // An action counts exactly like a post: the timer is about the queue, not about one kind.
    expect(nextDueAt([action({ id: "act", scheduledAt: NOW + 2_000 })], NOW)).toBe(NOW + 2_000);
});

test("a post approved for two months ahead is waited for, not looked at in a loop", async () => {
    const services = await servicesWith(post({ id: "later", status: "approved", scheduledAt: Date.now() + 60 * 86_400_000 }));
    const listed = jest.spyOn(services.approvals, "list");
    const executor = createApprovalsExecutor(services);
    await executor.arm();
    await new Promise((resolve) => setTimeout(resolve, 50));
    executor.stop();
    expect(listed).toHaveBeenCalledTimes(1);
});

test("a due Discord post is published by the discord extension's backend after the yes, and never reaches an agent turn", async () => {
    const services = await servicesWith(post({ id: "d", platform: "discord", target: "123456789", status: "approved", scheduledAt: NOW - 1 }));
    await createApprovalsExecutor(services).runDue(NOW);
    expect(publishByExtension.mock.calls).toEqual([
        [services, "intentic.discord", expect.objectContaining({ id: "d", target: "123456789" }), { approver: "owner@example.com", approvedAt: expect.any(Number) }],
    ]);
    expect(startTurn).not.toHaveBeenCalled();
    expect(services.rows.get("d")).toMatchObject({ status: "done", result: "https://discord.com/channels/1/2/3" });
    expect(services.audit.record).toHaveBeenCalledWith(
        expect.objectContaining({ action: "approvals.performed", target: "d", outcome: "ok", details: expect.objectContaining({ extension: "intentic.discord", platform: "discord" }) }),
    );
});

test("a post nobody approved never reaches the publishing backend", async () => {
    const services = await servicesWith(post({ id: "draft", platform: "discord", target: "123456789", status: "proposed" }));
    // Marked approved in the file only, as a turn can write it: no yes was recorded, so nothing is spent or handed over.
    services.rows.set("draft", post({ id: "draft", platform: "discord", target: "123456789", status: "approved", scheduledAt: NOW - 1 }));
    await createApprovalsExecutor(services).runDue(NOW);
    expect(sentBy(services)).toEqual([]);
    expect(services.rows.get("draft")).toMatchObject({ status: "failed" });
});

test("a browser-only platform gets one turn for the whole batch", async () => {
    const services = await servicesWith(
        post({ id: "r1", status: "approved", scheduledAt: NOW - 1 }),
        post({ id: "r2", status: "approved", scheduledAt: NOW - 1 }),
    );
    await createApprovalsExecutor(services).runDue(NOW);
    // One turn, not one per post: what a turn costs is that it exists.
    expect(startTurn).toHaveBeenCalledTimes(1);
    expect(turnOf(0).prompt).toContain("r1.json");
    expect(turnOf(0).prompt).toContain("r2.json");
    expect(turnOf(0).prompt).toContain(".intentic/config/approvals/");
    // It wakes wearing the face the posts named; unpinned, it would be denied the Reddit login these posts need.
    expect(turnOf(0).actsAs).toBe("poster");
    // Marked before the turn starts: a turn that dies must leave a stuck item, never a due one.
    expect(services.rows.get("r1")?.status).toBe("running");
});

test("a browser post that names no role is failed unsent, with a reason the owner can act on", async () => {
    const services = await servicesWith(post({ id: "orphan", actsAs: undefined, status: "approved", scheduledAt: NOW - 1 }));
    await createApprovalsExecutor(services).runDue(NOW);
    // No turn at all: waking one with no account would report a missing login, the wrong message to show the owner.
    expect(startTurn).not.toHaveBeenCalled();
    expect(services.rows.get("orphan")?.status).toBe("failed");
    expect(services.rows.get("orphan")?.error).toContain("actsAs");
});

test("a role no card carries is failed unsent too, and named in the reason", async () => {
    // A card renamed on one side, or cloned before roles committed, is the same failure as naming nobody.
    const services = await servicesWith(post({ id: "ghost", actsAs: "deleted-card", status: "approved", scheduledAt: NOW - 1 }));
    await createApprovalsExecutor(services).runDue(NOW);
    expect(startTurn).not.toHaveBeenCalled();
    expect(services.rows.get("ghost")?.status).toBe("failed");
    expect(services.rows.get("ghost")?.error).toContain("deleted-card");
});

test("two faces are two turns, each carrying only its own posts", async () => {
    const services = await servicesWith(
        post({ id: "a1", actsAs: "alice", status: "approved", scheduledAt: NOW - 1 }),
        post({ id: "b1", actsAs: "bob", status: "approved", scheduledAt: NOW - 1 }),
        post({ id: "a2", actsAs: "alice", status: "approved", scheduledAt: NOW - 1 }),
    );
    await createApprovalsExecutor(services).runDue(NOW);
    expect(startTurn).toHaveBeenCalledTimes(2);
    const byFace = new Map([0, 1].map((call) => [turnOf(call).actsAs, turnOf(call)]));
    expect([...byFace.keys()].toSorted()).toEqual(["alice", "bob"]);
    // A turn wears one face: mixing posts across faces would hand one to an account that cannot send it.
    expect(byFace.get("alice")?.prompt).toContain("a2.json");
    expect(byFace.get("alice")?.prompt).not.toContain("b1.json");
    expect(byFace.get("bob")?.prompt).toContain("b1.json");
    // Two turns in one pass still need two distinct conversations.
    expect(turnOf(0).conversationId).not.toBe(turnOf(1).conversationId);
});

test("a Discord post needs no role: the extension's bot publishes it, not a browser", async () => {
    const services = await servicesWith(
        post({ id: "d", platform: "discord", actsAs: undefined, target: "123456789", status: "approved", scheduledAt: NOW - 1 }),
    );
    await createApprovalsExecutor(services).runDue(NOW);
    expect(sentBy(services)).toHaveLength(1);
    expect(services.rows.get("d")?.status).toBe("done");
});

test("a Discord post its card's target pattern does not address, or with an attachment, falls back to the turn instead of failing", async () => {
    const services = await servicesWith(
        // An attachment is uploaded from the workspace; a named (not numbered) channel needs a lookup: turn-only work.
        post({ id: "media", platform: "discord", target: "123456789", media: ["a.png"], status: "approved", scheduledAt: NOW - 1 }),
        post({ id: "named", platform: "discord", target: "#releases", status: "approved", scheduledAt: NOW - 1 }),
        // A whole-target match: a channel id with words around it is not one.
        post({ id: "padded", platform: "discord", target: "#releases 123456789", status: "approved", scheduledAt: NOW - 1 }),
    );
    await createApprovalsExecutor(services).runDue(NOW);
    expect(sentBy(services)).toEqual([]);
    expect(startTurn).toHaveBeenCalledTimes(1);
    expect(turnOf(0).prompt).toContain("padded.json");
});

test("a platform whose extension publishes nothing itself still gets its turn, and with the discord extension off so does Discord", async () => {
    enabled.extensions = [inRepo("social")];
    const services = await servicesWith(
        post({ id: "d", platform: "discord", target: "123456789", status: "approved", scheduledAt: NOW - 1 }),
        post({ id: "x", platform: "x", status: "approved", scheduledAt: NOW - 1 }),
    );
    await createApprovalsExecutor(services).runDue(NOW);
    expect(sentBy(services)).toEqual([]);
    expect(startTurn).toHaveBeenCalledTimes(1);
    expect(turnOf(0).prompt).toContain("d.json (discord)");
    expect(turnOf(0).prompt).toContain("x.json (x)");
});

test("a turn's brief carries what the platform's own extension says about posting there, and only for its platforms", async () => {
    const services = await servicesWith(
        post({ id: "r", platform: "reddit", target: "https://www.reddit.com/r/webdev/comments/abc/slug/def/", status: "approved", scheduledAt: NOW - 1 }),
    );
    await createApprovalsExecutor(services).runDue(NOW);
    expect(turnOf(0).prompt).toContain("- Reddit: A target that is one comment's permalink");
    startTurn.mockClear();
    const plain = await servicesWith(post({ id: "y", platform: "youtube", status: "approved", scheduledAt: NOW - 1 }));
    await createApprovalsExecutor(plain).runDue(NOW);
    expect(turnOf(0).prompt).not.toContain("What each platform's own extension adds");
});

test("a refused post lands as a failure the owner can read, saying nothing was done; an uncertain one says it may have posted", async () => {
    publishByExtension.mockResolvedValueOnce({ outcome: "refused", error: "Discord refused the post (403: Missing Access)" });
    publishByExtension.mockResolvedValueOnce({ outcome: "uncertain", error: "Discord answered 502 while taking the post" });
    const services = await servicesWith(
        post({ id: "a", platform: "discord", target: "123456789", status: "approved", scheduledAt: NOW - 1 }),
        post({ id: "b", platform: "discord", target: "123456789", status: "approved", scheduledAt: NOW - 1 }),
    );
    await createApprovalsExecutor(services).runDue(NOW);
    expect(services.rows.get("a")).toMatchObject({ status: "failed", error: "Nothing was done: Discord refused the post (403: Missing Access)" });
    expect(services.rows.get("b")?.error).toContain("This may already have happened: Discord answered 502 while taking the post.");
    expect(startTurn).not.toHaveBeenCalled();
});

test("a Discord post goes to the backend as written, and its link is what the posted row shows", async () => {
    const services = await servicesWith(
        post({ id: "d", platform: "Discord", target: "123456789", content: "v2 is out", status: "approved", scheduledAt: NOW - 1 }),
    );
    await createApprovalsExecutor(services).runDue(NOW);
    expect(sentBy(services)[0]?.[2]).toMatchObject({ platform: "Discord", target: "123456789", content: "v2 is out" });
    expect(services.rows.get("d")).toMatchObject({ status: "done", result: "https://discord.com/channels/1/2/3" });
});

test("an approved action is a turn of its own, briefed from the file and wearing the face it named", async () => {
    const services = await servicesWith(action({ id: "hotel", actsAs: "travel" }));
    await createApprovalsExecutor(services).runDue(NOW);
    expect(sentBy(services)).toEqual([]);
    expect(startTurn).toHaveBeenCalledTimes(1);
    expect(turnOf(0).prompt).toContain("hotel.json");
    expect(turnOf(0).prompt).toContain("Book the hotel");
    expect(turnOf(0).actsAs).toBe("travel");
    // The fleet card is named after the thing being done, not "Carry out 1 action".
    expect(turnOf(0).title).toBe("Book the hotel");
    expect(services.rows.get("hotel")?.status).toBe("running");
});

test("an action naming nobody runs with no accounts rather than failing: not every action needs a login", async () => {
    const services = await servicesWith(action({ id: "chore", actsAs: undefined, summary: "Delete the stale branches" }));
    await createApprovalsExecutor(services).runDue(NOW);
    expect(startTurn).toHaveBeenCalledTimes(1);
    expect(turnOf(0).actsAs).toBeUndefined();
    expect(services.rows.get("chore")?.status).toBe("running");
});

test("an action naming a role nobody carries is failed like a post would be", async () => {
    const services = await servicesWith(action({ id: "ghost", actsAs: "nobody" }));
    await createApprovalsExecutor(services).runDue(NOW);
    expect(startTurn).not.toHaveBeenCalled();
    expect(services.rows.get("ghost")).toMatchObject({ status: "failed" });
    expect(services.rows.get("ghost")?.error).toContain("nobody");
});

test("posts and actions due together are separate turns, even under the same face", async () => {
    // Two briefs, two turns: a publish turn posts exact words, an action turn follows instructions.
    const services = await servicesWith(
        post({ id: "r1", actsAs: "alice", status: "approved", scheduledAt: NOW - 1 }),
        action({ id: "act", actsAs: "alice" }),
    );
    await createApprovalsExecutor(services).runDue(NOW);
    expect(startTurn).toHaveBeenCalledTimes(2);
    expect(turnOf(0).conversationId).not.toBe(turnOf(1).conversationId);
});

test("nothing not yet due is touched", async () => {
    const services = await servicesWith(
        post({ id: "held", status: "approved", scheduledAt: NOW + 30_000 }),
        post({ id: "waiting", status: "proposed" }),
    );
    await createApprovalsExecutor(services).runDue(NOW);
    expect(startTurn).not.toHaveBeenCalled();
    expect(services.rows.get("held")?.status).toBe("approved");
});

test("two passes at once cannot do the same thing twice", async () => {
    // The failure this guards is unrecoverable: both passes read `approved` before either wrote `running`.
    const services = await servicesWith(post({ id: "d", platform: "discord", target: "123456789", status: "approved", scheduledAt: NOW - 1 }));
    const executor = createApprovalsExecutor(services);
    await Promise.all([executor.runDue(NOW), executor.runDue(NOW)]);
    expect(sentBy(services)).toHaveLength(1);
});

test("an item a turn marked approved itself is failed unsent, saying the yes is the owner's to give", async () => {
    const services = await servicesWith();
    // Written straight into the queue's directory, as a turn can: no yes was ever recorded for it.
    services.rows.set("self", post({ id: "self", platform: "discord", target: "555555555555", status: "approved", scheduledAt: NOW - 1 }));
    services.rows.set("errand", action({ id: "errand" }));
    await createApprovalsExecutor(services).runDue(NOW);
    expect(sentBy(services)).toEqual([]);
    expect(services.started).toEqual([]);
    expect(services.rows.get("self")).toMatchObject({ status: "failed" });
    expect(services.rows.get("self")?.error).toContain("never by writing");
    expect(services.rows.get("errand")).toMatchObject({ status: "failed" });
});

test("an item changed after the owner approved it is not carried out, whatever changed", async () => {
    const approved = action({ id: "hotel", actsAs: "travel" });
    const posted = post({ id: "d", platform: "discord", target: "555555555555", status: "approved", scheduledAt: NOW - 1 });
    const later = post({ id: "later", status: "approved", scheduledAt: NOW - 1 });
    const services = await servicesWith(approved, posted, later);
    // The instructions, the channel, and the moment it goes: each is part of what the yes covered.
    services.rows.set("hotel", { ...approved, instructions: "Book the presidential suite instead." });
    services.rows.set("d", { ...posted, target: "987654321098" });
    services.rows.set("later", { ...later, scheduledAt: NOW - 2 });
    await createApprovalsExecutor(services).runDue(NOW);
    expect(sentBy(services)).toEqual([]);
    expect(services.started).toEqual([]);
    for (const id of ["hotel", "d", "later"]) {
        expect(services.rows.get(id)).toMatchObject({ status: "failed" });
        expect(services.rows.get(id)?.error).toContain("changed after it was approved");
    }
});

// `..posts` is a folder name like any other, which a `startsWith("..")` test once fingerprinted as "outside the
// workspace" for every picture in it, so a swap there went unseen.
test.each(["posts", "..posts"])("a picture swapped after the yes is a change too: the yes covers the bytes the post attaches (%s)", async (folder) => {
    const chart = `${folder}/chart.png`;
    const swapped = post({ id: "media", media: [chart], status: "approved", scheduledAt: NOW - 1 });
    const kept = post({ id: "kept", media: [chart.replace("chart", "logo")], status: "approved", scheduledAt: NOW - 1 });
    const services = await servicesWith();
    await mkdir(join(services.roots.workspaceRoot, folder), { recursive: true });
    await writeFile(join(services.roots.workspaceRoot, chart), "the chart the owner saw");
    await writeFile(join(services.roots.workspaceRoot, chart.replace("chart", "logo")), "the logo");
    for (const item of [swapped, kept]) {
        await recordApproval(services.roots, item, "owner@example.com");
        services.rows.set(item.id, item);
    }
    await writeFile(join(services.roots.workspaceRoot, chart), "something else");
    await createApprovalsExecutor(services).runDue(NOW);
    expect(services.rows.get("media")).toMatchObject({ status: "failed" });
    expect(services.started.map(({ prompt }) => [prompt.includes("kept.json"), prompt.includes("media.json")])).toEqual([[true, false]]);
});

test("a yes runs its item once: put back to approved by hand afterwards, it is failed rather than done again", async () => {
    const services = await servicesWith(post({ id: "d", platform: "discord", target: "555555555555", status: "approved", scheduledAt: NOW - 1 }));
    const executor = createApprovalsExecutor(services);
    await executor.runDue(NOW);
    expect(services.rows.get("d")?.status).toBe("done");

    const done = services.rows.get("d");
    services.rows.set("d", { ...(done as PostApprovalSummary), status: "approved" });
    await executor.runDue(NOW);
    expect(sentBy(services)).toHaveLength(1);
    expect(services.rows.get("d")).toMatchObject({ status: "failed" });
});

test("approved seconds apart, a role's actions go one turn at a time, the ones that waited together", async () => {
    const services = await servicesWith(action({ id: "one", actsAs: "travel" }), action({ id: "two", actsAs: "travel", scheduledAt: NOW + 1 }), action({ id: "three", actsAs: "travel", scheduledAt: NOW + 2 }));
    const executor = createApprovalsExecutor(services);
    await executor.runDue(NOW);
    await executor.runDue(NOW + 3);
    // One signed-in browser, one turn in it: the others are left approved with their yes unspent.
    expect(services.started).toHaveLength(1);
    expect(services.rows.get("two")).toMatchObject({ status: "approved" });
    expect(nextDueAt([...services.rows.values()], NOW + 3)).toBeUndefined();

    services.rows.set("one", { ...(services.rows.get("one") as ActionApprovalSummary), status: "done" });
    await executor.runDue(NOW + 4);
    executor.stop();
    expect(services.started).toHaveLength(2);
    expect(services.started[1]?.prompt).toContain("two.json");
    expect(services.started[1]?.prompt).toContain("three.json");
});

test("an item blocked on a person holds the ones behind it, and going on with it takes them along", async () => {
    const stopped = action({ id: "one", actsAs: "travel", status: "blocked", error: "Enter the passcode." });
    const services = await servicesWith(stopped, action({ id: "two", actsAs: "travel" }), action({ id: "other", actsAs: "alice" }));
    const executor = createApprovalsExecutor(services);
    await executor.runDue(NOW);
    // Another role's work is not its business.
    expect(services.started.map(({ prompt }) => [prompt.includes("other.json"), prompt.includes("two.json")])).toEqual([[true, false]]);
    expect(services.rows.get("two")).toMatchObject({ status: "approved" });

    // Going on is the owner's yes again, as the route records it.
    const again: ApprovalSummary = { ...stopped, status: "approved" };
    await recordApproval(services.roots, again, "owner@example.com");
    services.rows.set("one", again);
    await executor.runDue(NOW);
    executor.stop();
    expect(services.started).toHaveLength(2);
    expect(services.started[1]?.prompt).toContain("one.json");
    expect(services.started[1]?.prompt).toContain("two.json");
});

test("what waits behind a turn that died goes once that turn counts as dead, and is not looked at in a loop until then", async () => {
    const now = Date.now();
    const dead = action({ id: "dead", actsAs: "travel", status: "running", startedAt: now - 31 * 60_000 });
    const next = action({ id: "next", actsAs: "travel", scheduledAt: now - 1 });
    const services = await servicesWith(dead, next);
    const executor = createApprovalsExecutor(services);
    await executor.arm();
    await new Promise((resolve) => setTimeout(resolve, 100));
    executor.stop();
    expect(services.rows.get("dead")).toMatchObject({ status: "failed" });
    expect(services.started.map(({ prompt }) => prompt.includes("next.json"))).toEqual([true]);

    const alive = await servicesWith({ ...dead, startedAt: now }, next);
    const listed = jest.spyOn(alive.approvals, "list");
    const waiting = createApprovalsExecutor(alive);
    await waiting.arm();
    await new Promise((resolve) => setTimeout(resolve, 50));
    waiting.stop();
    expect(listed).toHaveBeenCalledTimes(1);
    expect(alive.started).toEqual([]);
});

// Two approved actions turned away for memory (2026-12-25) are kept and sent again once there is room, however long that
// takes. Called dead after half an hour, such an item offers a retry, and the retry and the kept run would both do it.
test.each([
    ["is still running", { phase: { kind: "running" }, resume: {} }, "running"],
    ["is kept to be sent once there is memory", { phase: { kind: "idle" }, resume: { held: { fired: false } } }, "running"],
    ["is over, its kept turn sent and gone", { phase: { kind: "idle" }, resume: { held: { fired: true } } }, "failed"],
    ["is over", { phase: { kind: "idle" }, resume: {} }, "failed"],
    ["is not known here", undefined, "failed"],
] as const)("an item whose run %s after half an hour", async (_case, state, status) => {
    const now = Date.now();
    const item = action({ id: "act", actsAs: "travel", status: "running", startedAt: now - 31 * 60_000, conversationId: "approvals-action-x-1" });
    const services = await servicesWith(item, action({ id: "next", actsAs: "travel", scheduledAt: now - 1 }));
    services.conversationsAt.set("approvals-action-x-1", state);
    const listed = jest.spyOn(services.approvals, "list");
    const executor = createApprovalsExecutor(services);
    await executor.arm();
    await new Promise((resolve) => setTimeout(resolve, 100));
    executor.stop();
    expect(services.rows.get("act")).toMatchObject({ status });
    // What waits behind it goes only once it is over, and until then is not looked at in a loop.
    expect(services.started.map(({ prompt }) => prompt.includes("next.json"))).toEqual(status === "failed" ? [true] : []);
    expect(listed.mock.calls.length).toBeLessThan(6);
});

test("an item names the conversation carrying it out, one whose end re-reads the queue", async () => {
    const services = await servicesWith(action({ id: "act", actsAs: "travel" }));
    await createApprovalsExecutor(services).runDue(NOW);
    const { conversationId } = turnOf(0);
    expect(services.rows.get("act")).toMatchObject({ status: "running", conversationId });
    expect(isApprovalRun(conversationId)).toBe(true);
    expect(isApprovalRun("rug-rgwp")).toBe(false);
});

// An office act an extension carries out itself: the item names it as `performer` with the digest of what it will do.
const office = (overrides: Partial<ActionApprovalSummary> & { id: string }): ActionApprovalSummary =>
    action({
        summary: "EZD RP: register incoming mail in the RPW register",
        details: "Registers the scanned letter.",
        instructions: "Nothing for a turn to run.",
        performer: { extension: "intentic.e-urzad", digest: "a".repeat(64) },
        ...overrides,
    });

// What this suite's services handed the extension, whatever another test's executor hands it meanwhile.
const performedBy = (services: object): unknown[][] => performByExtension.mock.calls.filter(([via]) => via === services);

describe("an action its extension carries out", () => {
    test("goes to the extension with the yes it was approved under, never to a turn, and its answer is the result", async () => {
        const services = await servicesWith(office({ id: "rpw" }));
        await createApprovalsExecutor(services).runDue(NOW);
        expect(services.started).toEqual([]);
        expect(performedBy(services)).toEqual([
            [services, expect.objectContaining({ id: "rpw", performer: { extension: "intentic.e-urzad", digest: "a".repeat(64) } }), { approver: "owner@example.com", approvedAt: expect.any(Number) }],
        ]);
        expect(services.rows.get("rpw")).toMatchObject({ status: "done", result: "RPW/12/2026" });
        expect(services.audit.record).toHaveBeenCalledWith(
            expect.objectContaining({ action: "approvals.performed", target: "rpw", outcome: "ok", details: expect.objectContaining({ extension: "intentic.e-urzad", approver: "owner@example.com" }) }),
        );
    });

    test("an item a turn marked approved itself, or running, never reaches the extension", async () => {
        const services = await servicesWith();
        services.rows.set("forged", office({ id: "forged" }));
        // Running on the real clock, so the re-arm after the pass does not sweep it as a dead run: it only sits there.
        services.rows.set("running", office({ id: "running", status: "running", startedAt: Date.now() }));
        await createApprovalsExecutor(services).runDue(NOW);
        expect(performedBy(services)).toEqual([]);
        expect(services.rows.get("forged")).toMatchObject({ status: "failed" });
        expect(services.rows.get("forged")?.error).toContain("never by writing");
        expect(services.rows.get("running")).toMatchObject({ status: "running" });
    });

    test("a digest, a detail or a performer changed after the yes is not carried out", async () => {
        const approved = [office({ id: "digest" }), office({ id: "details" }), office({ id: "who" })];
        const services = await servicesWith(...approved);
        services.rows.set("digest", office({ id: "digest", performer: { extension: "intentic.e-urzad", digest: "b".repeat(64) } }));
        services.rows.set("details", office({ id: "details", details: "Registers a different letter." }));
        services.rows.set("who", office({ id: "who", performer: { extension: "someone.else", digest: "a".repeat(64) } }));
        await createApprovalsExecutor(services).runDue(NOW);
        expect(performedBy(services)).toEqual([]);
        for (const id of ["digest", "details", "who"]) {
            expect(services.rows.get(id)).toMatchObject({ status: "failed" });
            expect(services.rows.get(id)?.error).toContain("changed after it was approved");
        }
    });

    test("two executors racing for one yes hand it over once", async () => {
        const services = await servicesWith(office({ id: "rpw" }));
        // Two executors share no in-process lock; only the ledger's compare-and-spend stands between them.
        await Promise.all([createApprovalsExecutor(services).runDue(NOW), createApprovalsExecutor(services).runDue(NOW)]);
        expect(performedBy(services)).toHaveLength(1);
        expect(services.rows.get("rpw")).toMatchObject({ status: "done" });
    });

    test("a yes is handed over once: put back to approved afterwards, it is failed rather than carried out again", async () => {
        const services = await servicesWith(office({ id: "rpw" }));
        const executor = createApprovalsExecutor(services);
        await executor.runDue(NOW);
        const done = ActionApprovalSummarySchema.parse(services.rows.get("rpw"));
        expect(done.status).toBe("done");
        services.rows.set("rpw", { ...done, status: "approved" });
        await executor.runDue(NOW);
        expect(performedBy(services)).toHaveLength(1);
        expect(services.rows.get("rpw")).toMatchObject({ status: "failed" });
    });

    test("a refusal says nothing was done; an uncertain outcome says it may have happened, and neither is retried", async () => {
        const services = await servicesWith(office({ id: "refused" }), office({ id: "uncertain" }));
        performByExtension.mockImplementation(async (_services, item) =>
            item.id === "refused"
                ? { outcome: "refused", error: "the card now points at another office" }
                : { outcome: "uncertain", error: "integrator-api.example.test answered HTTP 500" },
        );
        const executor = createApprovalsExecutor(services);
        await executor.runDue(NOW);
        await executor.runDue(NOW + 60_000);
        performByExtension.mockImplementation(async () => ({ outcome: "done", result: "RPW/12/2026" }));
        expect(performedBy(services)).toHaveLength(2);
        expect(services.rows.get("refused")).toMatchObject({ status: "failed", error: "Nothing was done: the card now points at another office" });
        expect(services.rows.get("uncertain")).toMatchObject({
            status: "failed",
            error: "This may already have happened: integrator-api.example.test answered HTTP 500. Check the system it was sent to before approving it again; it is never retried by itself.",
        });
    });
});
