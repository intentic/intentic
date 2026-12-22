import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { S2sThreadSchema, S2sThreadsListSchema } from "@intentic/sandbox-contract/schemas/s2s";
import { z } from "zod";
import { legacyMessageIdOf } from "../../account-routing/messages/drop-threads.js";
import { createApp } from "../../app.js";
import type { Caller } from "../../auth/auth.js";
import type { Services } from "../../composition.js";
import { testConfig } from "../../env.config.testing.js";
import { clientFor, proven } from "../../harness/route-client.testing.js";
import { services } from "../../harness/route-services.testing.js";
import { memoryMembersStore } from "../../harness/route-stores.testing.js";
import { runAgentTurn } from "../../harness/route-turns.testing.js";
import { turnProof } from "../../seams/workload-stamp.js";
import { openS2sDb } from "../store/s2s-db.js";
import { messageWakeOf } from "./message-wake.js";

// What a person does with a message another sandbox sent them, over the whole daemon's HTTP: who is shown it (the thread here is
// one a sandbox from before contacts dropped into, which is still kept), taking its files, deleting it; and whose
// conversation `--wake` may be said into.

const AGENT = { "x-intentic-agent": "agent-secret" };
const ADA = "ada@acme.test";

const AnswerSchema = z.looseObject({});
const json = async (response: Response | Promise<Response>) => {
    const answered = await response;
    return { status: answered.status, body: AnswerSchema.parse(await answered.json()) };
};

// The receiving sandbox: Ada is a collaborator who runs agents, and its editor is hers.
const receiving = () => {
    const historyRoot = mkdtempSync(join(tmpdir(), "receiver-history-"));
    const svc: Services = services({
        config: { ...testConfig, historyRoot },
        auth: { authorize: async () => proven(ADA, "collaborator") },
        members: memoryMembersStore([
            { email: ADA, tier: "collaborator" },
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

test("words to wake a conversation reach only that person's own, and only while a turn of it runs", async () => {
    const receiver = receiving();
    await runAgentTurn(clientFor(receiver.app), { prompt: "plan the release", conversationId: "ada-talk", isolated: true });
    const wake = messageWakeOf(() => receiver.services);
    const ada: Caller = { email: ADA, tier: "collaborator", agents: "run" };
    expect(wake.refusal(ada, "ada-talk")).toBeUndefined();
    // Nobody's conversation, someone else's, and a person below the floor are each refused in words.
    expect(wake.refusal(ada, "not-hers")).toContain("has no conversation not-hers of their own");
    expect(wake.refusal({ ...ada, email: "gus@acme.test" }, "ada-talk")).toContain("has no conversation ada-talk of their own");
    expect(wake.refusal({ email: "vic@acme.test", tier: "viewer" }, "ada-talk")).toContain("may not do that here");

    const words = { sandbox: "ops", person: ADA, text: "the numbers are in", files: 0, thread: "t-1", message: "m-1" };
    // No turn running: nothing is started.
    expect(await wake.say("ada-talk", words)).toBe(false);
    expect(receiver.steered).toEqual([]);
    receiver.live.add("ada-talk");
    expect(await wake.say("ada-talk", words)).toBe(true);
    const [said] = receiver.steered;
    expect(said).toMatchObject({ conversationId: "ada-talk", outside: expect.stringContaining("ops") });
    // What the woken turn reads points at where the message waits.
    expect(said?.text).toContain("the numbers are in");
    expect(said?.text).toContain("messages show t-1");
});
