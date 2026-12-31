import { existsSync } from "node:fs";
import { mkdtemp, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TranscriptRow } from "@intentic/sandbox-contract/events/transcript";
import type { CopyPlan } from "@intentic/sandbox-contract/schemas/sandbox-copies";
import type { PersistedAgent } from "../../conversations/registry/agents-store.js";
import { conversationEntry } from "../../conversations/registry/agents-store.testing.js";
import { conversationsDbPath, openConversationsDb } from "../../store/conversations-db.js";
import { type CopyDaemon, copyDaemon, jobEnded } from "../copies.testing.js";
import { until } from "../engine/engine.testing.js";
import { write } from "./content-kinds.testing.js";

// Every conversation of one daemon in another, over HTTP: they land beside what is there, whole and with what was attached,
// a person's assistant under a name of its own, and nothing of a private one.

const open: CopyDaemon[] = [];
const pair = async (): Promise<{ readonly from: CopyDaemon; readonly to: CopyDaemon }> => {
    const [from, to] = [await copyDaemon("source"), await copyDaemon("target")];
    open.push(from, to);
    return { from, to };
};
afterEach(async () => {
    await Promise.all(open.splice(0).map(async (daemon) => daemon.close()));
});

const said = (text: string, output?: string): TranscriptRow[] => [
    { role: "user", text },
    {
        role: "assistant",
        text: `on ${text}`,
        ...(output === undefined
            ? {}
            : { tools: [{ id: "t1", name: "Bash", category: "execute", status: "completed", content: [{ type: "text", text: output }] }] }),
    },
];

const talk = async (daemon: CopyDaemon, entry: Partial<PersistedAgent> & { readonly id: string }, rows: readonly TranscriptRow[]): Promise<void> => {
    const whole = conversationEntry({ createdAt: 1000, updatedAt: 2000, ...entry });
    // Landed as an arrival is: the daemon has its database open, and may hold it in memory.
    const arriving = conversationsDbPath(await mkdtemp(join(tmpdir(), "conversations-kind-")));
    const { db } = openConversationsDb(arriving);
    db.prepare("INSERT INTO conversation(id, record) VALUES (?, ?)").run(whole.id, JSON.stringify(whole));
    db.close();
    await daemon.services.conversationsDb.adopt(arriving, (ids) => daemon.services.agents.adopted(ids));
    await daemon.services.transcripts.append(whole, rows);
};

const planned = async (to: CopyDaemon, from: CopyDaemon): Promise<CopyPlan> => {
    const { offer } = await from.client.copies.offer({ ...(await to.client.copies.request()), credentials: false });
    const { token } = await to.client.copies.plan({ offer });
    let plan: CopyPlan | undefined;
    await until(async () => {
        ({ plan } = await to.client.copies.state());
        return plan?.token === token && plan.measuring !== true;
    }, 30_000);
    // SAFETY: `until` ends only once it is there.
    return plan as CopyPlan;
};

const words = async (daemon: CopyDaemon, id: string): Promise<string[]> =>
    (await daemon.services.transcripts.read(conversationEntry({ id }))).map(({ text }) => text);
const HOME = "home-0011223344556677";
const LONG = "long output\n".repeat(4000);
const SECRET = "private output\n".repeat(4000);

test("they land beside what is here, an assistant under its own name, and nothing of a private one", async () => {
    const { from, to } = await pair();
    const upload = ".intentic/records/artifacts/attachments/up1/pic.png";
    const hidden = ".intentic/records/artifacts/attachments/up2/pic.png";
    write(from.workspace, {
        [upload]: "picture",
        [hidden]: "hidden",
        ".intentic/records/artifacts/pages/c1/page.html": "page",
        ".intentic/records/artifacts/pages/private1/page.html": "private",
    });
    await talk(from, { id: "c1", sessionId: "session-1", updatedAt: 5000 }, said(`look at ${upload}`, LONG));
    await talk(from, { id: HOME, identity: { home: true } }, said("at home there"));
    await talk(from, { id: "child", identity: { startedBy: `agent:${HOME}` } }, said("for home"));
    await talk(from, { id: "private1", seal: { since: 1, readers: [{ email: "a@example.com" }] } }, said(`look at ${hidden}`, SECRET));
    await talk(from, { id: "both" }, said("theirs"));
    await talk(to, { id: HOME, createdAt: 9000, identity: { home: true } }, said("at home here"));
    await talk(to, { id: "both" }, said("mine"));

    const plan = await planned(to, from);
    const item = plan.items.find(({ kind }) => kind === "conversations");
    expect(item).toMatchObject({
        id: "conversations:all",
        label: "Conversations",
        detail: "4 conversations, 1 private one not among them",
        state: "new",
        recommended: true,
        credentials: false,
        bytes: expect.any(Number),
        changedAt: 5000,
    });

    const { id } = await to.client.copies.start({ token: plan.token, items: ["conversations:all"], credentials: false });
    const job = await jobEnded(to, id);
    expect(job.items[0]).toMatchObject({ phase: "done", undoable: true });
    const was = `was-${HOME}-${(1000).toString(36)}`;
    expect(to.services.agents.ids().toSorted()).toEqual(["both", "c1", "child", HOME, was].toSorted());
    expect(await words(to, "c1")).toEqual([`look at ${upload}`, `on look at ${upload}`]);
    expect(JSON.stringify(await to.services.transcripts.read(conversationEntry({ id: "c1" })))).toContain(JSON.stringify(LONG));
    expect(await words(to, "both")).toEqual(["mine", "on mine"]);
    expect(await words(to, HOME)).toEqual(["at home here", "on at home here"]);
    expect(await words(to, was)).toEqual(["at home there", "on at home there"]);
    expect(to.services.agents.entry(was)).toMatchObject({ identity: {}, social: { title: { text: "Assistant on local" } } });
    expect(to.services.agents.entry(was)?.identity.home).toBeUndefined();
    expect(to.services.agents.entry("child")?.identity.startedBy).toBe(`agent:${was}`);
    // Its runtime's session stays where it is.
    expect(to.services.agents.entry("c1")?.sessionId).toBeUndefined();
    expect(existsSync(join(to.workspace, upload))).toBe(true);
    expect(existsSync(join(to.workspace, hidden))).toBe(false);
    expect(existsSync(join(to.workspace, ".intentic/records/artifacts/pages/c1/page.html"))).toBe(true);
    expect(existsSync(join(to.workspace, ".intentic/records/artifacts/pages/private1"))).toBe(false);
    expect((await readdir(join(to.history, "blobs"), { recursive: true })).filter((name) => name.endsWith(".zst"))).toHaveLength(1);
    expect(await readdir(join(from.history, "trash")).catch(() => [])).toEqual([]);

    const again = await planned(to, from);
    expect(again.items.find(({ kind }) => kind === "conversations")?.state).toBe("same");

    // One gone on with here is somebody's now.
    await to.services.transcripts.append(conversationEntry({ id: "child" }), said("and here"));
    await to.client.copies.undo({ job: id, items: ["conversations:all"] });
    await until(async () => (await jobEnded(to, id)).items[0]?.phase === "undone", 30_000);
    expect(to.services.agents.ids().toSorted()).toEqual(["both", "child", HOME].toSorted());
    expect(existsSync(join(to.history, "conversations/c1"))).toBe(false);
    expect(existsSync(join(to.workspace, upload))).toBe(false);
    expect(await words(to, "both")).toEqual(["mine", "on mine"]);
    // Two whole daemons are composed, copy over HTTP and wait on the disk: seconds on a quiet machine, many on a busy one.
}, 90_000);
