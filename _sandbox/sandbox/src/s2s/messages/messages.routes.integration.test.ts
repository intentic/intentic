import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { S2sThreadSchema, S2sThreadsListSchema } from "@intentic/sandbox-contract/schemas/s2s";
import { unstubbed } from "@intentic/testing";
import { z } from "zod";
import { legacyMessageIdOf } from "../../account-routing/messages/drop-threads.js";
import { createApp } from "../../app.js";
import type { Services } from "../../composition.js";
import { testConfig } from "../../env.config.testing.js";
import { clientFor, proven } from "../../harness/route-client.testing.js";
import { services } from "../../harness/route-services.testing.js";
import { memoryMembersStore } from "../../harness/route-stores.testing.js";
import { runAgentTurn } from "../../harness/route-turns.testing.js";
import { turnProof } from "../../seams/workload-stamp.js";
import { chatDoorsOf } from "../chats/chat-doors.js";
import type { ContactRow } from "../contacts/contacts-store.js";
import { openS2sDb } from "../store/s2s-db.js";

// What a person does with a message another sandbox sent them, over the whole daemon's HTTP: who is shown it (the thread here is
// one a sandbox from before contacts dropped into, which is still kept), taking its files, deleting it; and how
// a contact's words land in a chat here (chats/chat-doors.ts).

const AGENT = { "x-intentic-agent": "agent-secret" };
const ADA = "ada@acme.test";

const AnswerSchema = z.looseObject({});
const json = async (response: Response | Promise<Response>) => {
    const answered = await response;
    return { status: answered.status, body: AnswerSchema.parse(await answered.json()) };
};

// The receiving sandbox: Ada is a collaborator who runs agents, and its editor is hers.
const receiving = (tier: "collaborator" | "maintainer" = "collaborator") => {
    const historyRoot = mkdtempSync(join(tmpdir(), "receiver-history-"));
    const svc: Services = services({
        config: { ...testConfig, historyRoot },
        auth: { authorize: async () => proven(ADA, tier) },
        members: memoryMembersStore([
            { email: ADA, tier },
        ]),
        ownerEmail: async () => "owner@acme.test",
        turnCheckpoints: { record: async () => {}, of: async () => undefined, all: async () => new Map(), truncate: async () => {} },
        async *agent() {
            yield { kind: "session", sessionId: "sess-home" };
            yield { kind: "done" };
        },
        sessions: {
            list: async () => [],
            read: async () => [{ role: "user" as const, text: "plan the release" }],
            readTail: async () => [],
            search: async () => [],
            exists: async () => true,
        },
    });
    const steered: { conversationId: string; text: string; outside?: string | undefined }[] = [];
    const live = new Set<string>();
    // A turn is running only where a suite says one is: steer reaches it, and nothing else.
    // Takes land in a workspace of the suite's own, written for real.
    const workspaceRoot = mkdtempSync(join(tmpdir(), "receiver-workspace-"));
    const withSteer: Services = {
        ...svc,
        workspace: { ...svc.workspace, root: workspaceRoot },
        files: {
            ...svc.files,
            write: async (path, content) => {
                mkdirSync(dirname(path), { recursive: true });
                writeFileSync(path, content);
            },
        },
        turns: {
            ...svc.turns,
            steer: async (conversationId, steer) => {
                if (!live.has(conversationId)) {
                    return false;
                }
                steered.push({ conversationId, text: steer.text, outside: steer.outside });
                return true;
            },
        },
    };
    const app = createApp(withSteer);
    return { app, services: withSteer, historyRoot, steered, live };
};

// The receiver's threads, as whoever the headers make the asker (Ada signed in, with none).
const threadsOf = async (to: ReturnType<typeof receiving>, headers: Record<string, string> = {}) =>
    S2sThreadsListSchema.parse(await (await to.app.request("http://sandbox.test/s2s/threads", { headers })).json()).threads;
const threadOf = async (to: ReturnType<typeof receiving>, id: string) => S2sThreadSchema.parse(await (await to.app.request(`http://sandbox.test/s2s/threads/${id}`)).json());

test("a message is shown to its thread's person and never to a shell that names no turn, taken into the workspace, and deleted", async () => {
    const receiver = receiving();
    const message = legacyMessageIdOf("drop-1");
    await receiver.services.s2s.threads.file(
        { contact: "legacy-ops", wire: "drops", legacy: { sandboxId: "aaaaaaaaaaaa", sandboxName: "ops", person: ADA } },
        {
            id: message,
            direction: "in",
            kind: "message",
            text: "the logs you asked for",
            attachments: [
                { name: "app.log", size: 4 },
                { name: "notes.md", size: 5 },
            ],
            as: ADA,
            sentAt: 1_800_000_000_000,
            receivedAt: 1_800_000_000_000,
            read: false,
        },
        [
            { name: "app.log", bytes: Buffer.from("boom") },
            { name: "notes.md", bytes: Buffer.from("# why") },
        ],
    );

    // Ada's editor lists the sender's thread, hers. A shell naming no conversation is refused the list (403), not shown an
    // empty one: an agent can unset its own variables, and an operated shell read "No contacts yet" as true.
    const [thread, ...more] = await threadsOf(receiver);
    expect(more).toEqual([]);
    if (thread === undefined) {
        throw new Error("no thread for the message");
    }
    expect(thread).toMatchObject({ contactName: "ops", scope: { kind: "person", person: ADA }, unread: 1, messages: 1, last: { direction: "in", preview: "the logs you asked for" } });
    const { id } = thread;
    expect((await threadOf(receiver, id)).messages).toEqual([
        {
            id: message,
            thread: id,
            contact: thread.contact,
            direction: "in",
            kind: "message",
            text: "the logs you asked for",
            attachments: [
                { name: "app.log", size: 4 },
                { name: "notes.md", size: 5 },
            ],
            as: ADA,
            sentAt: expect.any(Number),
            receivedAt: expect.any(Number),
            read: false,
        },
    ]);
    const shell = await receiver.app.request("http://sandbox.test/s2s/threads", { headers: AGENT });
    expect({ status: shell.status, body: await shell.json() }).toEqual({ status: 403, body: expect.objectContaining({ message: expect.stringContaining("names no conversation") }) });
    // A turn acting for nobody on it (the owner here) is shown none of it.
    const turn = { ...AGENT, "x-intentic-conversation": "owner-talk", "x-intentic-turn-proof": turnProof("owner-talk") };
    expect(await threadsOf(receiver, turn)).toEqual([]);
    expect((await receiver.app.request(`http://sandbox.test/s2s/messages/${message}/files/app.log`, { headers: turn })).status).toBe(404);

    // The files come back whole to whoever is shown the thread (here Ada, signed in), and Take writes them into a
    // folder of the workspace.
    expect(await (await receiver.app.request(`http://sandbox.test/s2s/messages/${message}/files/app.log`)).text()).toBe("boom");
    const take = () =>
        receiver.app.request(`http://sandbox.test/s2s/messages/${message}/take`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ dest: "from-ops" }),
        });
    expect(await json(take())).toMatchObject({ status: 200, body: { files: ["app.log", "notes.md"] } });
    expect(readFileSync(join(receiver.services.workspace.root, "from-ops", "app.log"), "utf8")).toBe("boom");
    // A second take onto the same files is refused rather than overwriting them.
    expect((await take()).status).toBe(409);
    // Never out of the workspace.
    const outside = await receiver.app.request(`http://sandbox.test/s2s/messages/${message}/take`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ dest: "../elsewhere" }),
    });
    expect(outside.status).toBe(400);

    expect((await receiver.app.request(`http://sandbox.test/s2s/threads/${id}`, { method: "DELETE" })).status).toBe(200);
    expect(await threadsOf(receiver)).toEqual([]);
    // It was in s2s.db, sealed, and went with the delete.
    expect(existsSync(join(receiver.historyRoot, "s2s-files"))).toBe(false);
    expect(openS2sDb(receiver.historyRoot).db.prepare("SELECT count(*) AS n FROM file").get()?.["n"]).toBe(0);
});

// A receiver with a chat of Ada's whose first turn has run. She has Full access: a turn for anyone below it runs in an
// isolated environment, which there is none of here, and the words it refuses hold the chat's queue.
const withChat = async () => {
    const receiver = receiving("maintainer");
    await runAgentTurn(clientFor(receiver.app), { prompt: "plan the release", conversationId: "ada-talk", isolated: true });
    expect(receiver.services.agents.entry("ada-talk")?.ending).not.toMatchObject({ kind: "failed" });
    return receiver;
};

test("a contact's words land in a chat as they do from another chat: into its running turn, or opening one when it is idle", async () => {
    const receiver = await withChat();
    const doors = chatDoorsOf(() => receiver.services);
    const contact = unstubbed<ContactRow>("contact", { id: "c1", name: "ops", address: "sandbox-2.example.com", scope: { kind: "sandbox" } });
    expect(doors.standing("ada-talk")).toBe("open");
    expect(doors.standing("not-hers")).toBe("gone");

    expect(await doors.say(contact, "ada-talk", "the numbers are in")).toMatchObject({ how: "started" });
    receiver.live.add("ada-talk");
    expect(await doors.say(contact, "ada-talk", "and the totals")).toEqual({ how: "steered" });
    expect(receiver.steered).toMatchObject([{ conversationId: "ada-talk", text: "and the totals", outside: 'a message from the sandbox "ops" (sandbox-2.example.com)' }]);
    expect(await doors.say(contact, "not-hers", "hello")).toEqual({ how: "held", reason: "the chat is no longer here" });
});

test("a contact starts at most twenty turns an hour here, and what comes after waits in its thread", async () => {
    const receiver = await withChat();
    const opened: string[] = [];
    const turns: Services["turns"] = {
        ...receiver.services.turns,
        say: async ({ turn }) => {
            opened.push(turn.prompt);
            return { messageId: "m", conversationId: "ada-talk", delivered: "started" };
        },
    };
    const doors = chatDoorsOf(() => ({ ...receiver.services, turns }));
    const contact = unstubbed<ContactRow>("contact", { id: "c1", name: "ops", address: "sandbox-2.example.com", scope: { kind: "sandbox" } });
    for (let at = 0; at < 20; at += 1) {
        expect(await doors.say(contact, "ada-talk", `message ${at}`)).toEqual({ how: "started" });
    }
    expect(await doors.say(contact, "ada-talk", "one more")).toMatchObject({ how: "held", reason: expect.stringContaining("20 turns") });
    expect(opened).toHaveLength(20);
});
