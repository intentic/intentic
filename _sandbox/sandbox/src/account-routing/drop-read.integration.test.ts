import { generateKeyPairSync } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { mintSandboxPass, type PassScope, ROUTE_SECRET_HEADER, SANDBOX_PASS_HEADER } from "@intentic/sandbox-contract/sandbox-pass";
import type { Need } from "@intentic/sandbox-contract/schemas/needs";
import { S2sThreadSchema, S2sThreadsListSchema } from "@intentic/sandbox-contract/schemas/s2s";
import { unstubbed } from "@intentic/testing";
import { sandboxIdFromToken } from "@intentic/sandbox-contract/tunnel-ids";
import { z } from "zod";
import { createApp } from "../app.js";
import type { Services } from "../composition.js";
import { testConfig } from "../env.config.testing.js";
import { clientFor, proven } from "../harness/route-client.testing.js";
import { memoryMembersStore } from "../harness/route-stores.testing.js";
import { services } from "../harness/route-services.testing.js";
import { createPlatformIdentityKey } from "../auth/platform/platform-identity-key.js";
import { runAgentTurn } from "../harness/route-turns.testing.js";
import { legacyMessageIdOf } from "./messages/drop-threads.js";
import { turnProof } from "../seams/workload-stamp.js";
import { plantPairing } from "./pairings.testing.js";
import { openS2sDb } from "../s2s/store/s2s-db.js";

// Routing as a person, over HTTP. The receiving half is the doors a sandbox from before contacts still calls (the drop door,
// the read doors), a pass and the person's pairing in hand: only a person on the roster at the drop floor and paired with the
// sender gets anything in; a drop lands as a message in its sender's thread and is taken from there; `wake` reaches only that
// person's own conversation; a read sees only what the person may read there, a private conversation never. The sending half
// sends nothing that way any more: with no contact for the person there it asks them for one, or says the target is too old.

const { privateKey, publicKey } = generateKeyPairSync("ed25519", {
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
});
const RECEIVER_TOKEN = "connect-token-of-the-receiver";
const SENDER_TOKEN = "connect-token-of-the-sender";
const RECEIVER = sandboxIdFromToken(RECEIVER_TOKEN) ?? "";
const SENDER = sandboxIdFromToken(SENDER_TOKEN) ?? "";
const HOME = "https://home.sbx.test";
const AGENT = { "x-intentic-agent": "agent-secret" };
const ADA = "ada@acme.test";

const AnswerSchema = z.looseObject({});
const json = async (response: Response | Promise<Response>) => {
    const answered = await response;
    return { status: answered.status, body: AnswerSchema.parse(await answered.json()) };
};

// The receiving sandbox: Ada is a collaborator who runs agents, Vic a viewer, Max a maintainer; its editor is Ada's.
const receiving = () => {
    const historyRoot = mkdtempSync(join(tmpdir(), "receiver-history-"));
    const svc: Services = services({
        config: { ...testConfig, connectToken: RECEIVER_TOKEN, historyRoot },
        auth: { authorize: async () => proven(ADA, "collaborator") },
        platformIdentityKey: createPlatformIdentityKey(publicKey),
        members: memoryMembersStore([
            { email: ADA, tier: "collaborator" },
            { email: "vic@acme.test", tier: "viewer" },
            { email: "max@acme.test", tier: "maintainer" },
        ]),
        ownerEmail: async () => "owner@acme.test",
        // Each author chooses, so a conversation opened private is born sealed to its author.
        sealHouse: unstubbed<Services["sealHouse"]>("sealHouse", { read: async () => ({ mode: "chooses" as const, defaults: {} }) }),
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

// The sending sandbox, whose owner is the person every send goes as (a conversation acting for nobody acts for its owner).
const sending = (person: { email: string }) => {
    const historyRoot = mkdtempSync(join(tmpdir(), "sender-history-"));
    const agentAuthDir = mkdtempSync(join(tmpdir(), "sender-auth-"));
    // The cards a send raised, by conversation: a need raised is all the sending side does about a missing pairing.
    const raised: { conversationId: string; kind: string }[] = [];
    const base = services({
        config: { ...testConfig, connectToken: SENDER_TOKEN, historyRoot, agentAuthDir, platform: { ...testConfig.platform, url: platformUrl } },
        ownerEmail: async () => person.email,
    });
    const svc: Services = {
        ...base,
        needs: {
            ...base.needs,
            observe: async (conversationId, subject, title) => {
                raised.push({ conversationId, kind: subject.kind });
                return unstubbed<Need>("need", { id: `need-${raised.length}`, conversationId, subject, title });
            },
        },
    };
    return { app: createApp(svc), services: svc, historyRoot, raised };
};

// The platform's directory: a pass for whichever scope and person is asked, to the receiver.
let platform: Server | undefined;
let platformUrl = "";
const passFor = (scope: PassScope, person: string): string =>
    mintSandboxPass(privateKey, { from: SENDER, fromName: "ops", to: RECEIVER, scope, person, issuedAtMs: Date.now() });

beforeAll(async () => {
    platform = createServer((request, response) => {
        let raw = "";
        request.on("data", (chunk: Buffer) => {
            raw += chunk.toString();
        });
        request.on("end", () => {
            // Anything else the sender's daemon asks the platform (a heard run-out, an announce) is a route it does not serve.
            const asked = z
                .object({ scope: z.enum(["report", "drop", "read", "task"]), person: z.string() })
                .safeParse(request.url === "/projects/route" ? JSON.parse(raw) : undefined).data;
            if (asked === undefined) {
                response.writeHead(404).end();
                return;
            }
            const answer = {
                scope: asked.scope,
                sandboxId: RECEIVER,
                name: "home",
                address: HOME,
                pass: passFor(asked.scope, asked.person),
                expiresAt: new Date(Date.now() + 600_000).toISOString(),
            };
            response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(answer));
        });
    });
    await new Promise<void>((resolve) => platform?.listen(0, "127.0.0.1", resolve));
    // SAFETY: a server listening on a TCP port answers its address as an AddressInfo.
    platformUrl = `http://127.0.0.1:${(platform.address() as AddressInfo).port}`;
});
afterAll(() => platform?.close());

// The headers a sandbox from before contacts routes as `person` with: a pass for the scope, and the pairing made there.
const routedAs = async (to: ReturnType<typeof receiving>, scope: PassScope, person: string): Promise<Record<string, string>> => ({
    [SANDBOX_PASS_HEADER]: passFor(scope, person),
    [ROUTE_SECRET_HEADER]: await plantPairing(to.historyRoot, { from: SENDER, fromName: "ops", person }),
    "content-type": "application/json",
});

// One drop at the receiver's door, as a sandbox from before contacts sends it.
const drop = async (to: ReturnType<typeof receiving>, person: string, body: object, wake?: string) =>
    json(
        to.app.request(`http://sandbox.test/account/drop${wake === undefined ? "" : `?wake=${wake}`}`, {
            method: "POST",
            headers: await routedAs(to, "drop", person),
            body: JSON.stringify({ id: crypto.randomUUID(), files: [], ...body }),
        }),
    );

// `contacts send` as a proven turn of `conversationId` on the sender.
const send = (from: ReturnType<typeof sending>, body: object, conversationId = "sender-talk") =>
    json(
        from.app.request("http://sandbox.test/account/drops", {
            method: "POST",
            headers: {
                ...AGENT,
                "x-intentic-conversation": conversationId,
                "x-intentic-turn-proof": turnProof(conversationId),
                "content-type": "application/json",
            },
            body: JSON.stringify(body),
        }),
    );

const file = (name: string, text: string) => ({ name, data: Buffer.from(text).toString("base64") });

// The receiver's threads, as whoever the headers make the asker (Ada signed in, with none).
const threadsOf = async (to: ReturnType<typeof receiving>, headers: Record<string, string> = {}) =>
    S2sThreadsListSchema.parse(await (await to.app.request("http://sandbox.test/s2s/threads", { headers })).json()).threads;
const threadOf = async (to: ReturnType<typeof receiving>, id: string) => S2sThreadSchema.parse(await (await to.app.request(`http://sandbox.test/s2s/threads/${id}`)).json());

describe("a send to a sandbox the person is in", () => {
    test("with no contact of theirs there sends nothing and raises their card in the sending conversation", async () => {
        const from = sending({ email: ADA });
        const answer = await send(from, { sandbox: "home", note: "the logs you asked for", files: [file("app.log", "boom")] });
        expect(answer).toMatchObject({
            status: 200,
            body: { state: "asked", needId: expect.any(String), reason: expect.stringContaining("a card asks them now") },
        });
        expect(from.raised).toEqual([{ conversationId: "sender-talk", kind: "route" }]);
    });

    test("running a build from before contacts is refused in words, with no card", async () => {
        const from = sending({ email: ADA });
        jest.spyOn(from.services.s2s.core.deps, "resolve").mockResolvedValue({ ok: false, code: "too_old", message: "home.sbx.test answers no s2s" });
        const answer = await send(from, { sandbox: "home", note: "hello" });
        expect(answer).toMatchObject({ status: 200, body: { state: "refused", reason: expect.stringContaining("home runs a build from before contacts") } });
        expect(from.raised).toEqual([]);
        // A read of it says the same.
        const turn = { ...AGENT, "x-intentic-conversation": "sender-talk", "x-intentic-turn-proof": turnProof("sender-talk") };
        const roster = await json(from.app.request("http://sandbox.test/fleet?on=home", { headers: turn }));
        expect(roster).toMatchObject({ status: 502, body: { message: expect.stringContaining("update that sandbox") } });
    });
});

describe("a drop from a sandbox before contacts", () => {
    test("is refused to a person below the drop floor, a viewer", async () => {
        const to = receiving();
        expect(await drop(to, "vic@acme.test", { note: "the logs you asked for" })).toMatchObject({ status: 403, body: { code: "floor", error: expect.stringContaining("may not drop here") } });
        expect(await to.services.s2s.threads.list()).toEqual([]);
    });

    test("is refused without the person's pairing", async () => {
        const to = receiving();
        const unpaired = await json(
            to.app.request("http://sandbox.test/account/drop", {
                method: "POST",
                headers: { [SANDBOX_PASS_HEADER]: passFor("drop", ADA), "content-type": "application/json" },
                body: JSON.stringify({ id: crypto.randomUUID(), note: "hello", files: [] }),
            }),
        );
        expect(unpaired).toMatchObject({ status: 403, body: { code: "pairing" } });
        expect(await to.services.s2s.threads.list()).toEqual([]);
    });

    test("is a message in its sender's thread, shown to its person and never to a shell that names no turn, taken, and deleted", async () => {
        const receiver = receiving();
        const answer = await drop(receiver, ADA, { note: "the logs you asked for", files: [file("app.log", "boom"), file("notes.md", "# why")] });
        expect(answer).toMatchObject({ status: 200, body: { ok: true } });
        const message = legacyMessageIdOf(String(answer.body["id"]));

        // Ada's editor lists the sender's thread, hers. A shell naming no conversation is refused the list (403), not shown an
        // empty one: an agent can unset its own variables, and an operated shell read "No contacts yet" as true.
        const [thread, ...more] = await threadsOf(receiver);
        expect(more).toEqual([]);
        if (thread === undefined) {
            throw new Error("no thread for the drop");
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
        // It is in s2s.db, sealed, gone with the delete, and never in the old inbox.
        expect(existsSync(join(receiver.historyRoot, "s2s-files"))).toBe(false);
        expect(openS2sDb(receiver.historyRoot).db.prepare("SELECT count(*) AS n FROM file").get()?.["n"]).toBe(0);
        expect(readdirSync(receiver.historyRoot)).not.toContain("account-inbox");
    });

    test("with wake reaches only that person's own conversation, and only while a turn of it runs", async () => {
        const receiver = receiving();
        await runAgentTurn(clientFor(receiver.app), { prompt: "plan the release", conversationId: "ada-talk", isolated: true });

        // Someone else's conversation, or none at all, is refused before anything lands.
        expect(await drop(receiver, ADA, { note: "for you" }, "not-hers")).toMatchObject({
            status: 403,
            body: { code: "wake", error: expect.stringContaining("has no conversation not-hers of their own") },
        });

        // Hers, with no turn running: kept in her thread, nothing started.
        expect(await drop(receiver, ADA, { note: "for later" }, "ada-talk")).toMatchObject({ status: 200, body: { woke: false } });
        expect(receiver.steered).toEqual([]);

        // Hers, while a turn of it runs: said into it as outside content.
        receiver.live.add("ada-talk");
        expect(await drop(receiver, ADA, { note: "the numbers are in" }, "ada-talk")).toMatchObject({ status: 200, body: { woke: true } });
        // Read before the match below, which leaves its matchers in the array it compared.
        const saidText = receiver.steered[0]?.text ?? "";
        expect(receiver.steered).toMatchObject([
            { conversationId: "ada-talk", text: expect.stringContaining("the numbers are in"), outside: expect.stringContaining("ops") },
        ]);
        const [thread] = await threadsOf(receiver);
        const said = (await threadOf(receiver, thread?.id ?? "")).messages;
        expect(said.map((message) => message.text)).toEqual(["for later", "the numbers are in"]);
        // What the woken turn reads points at where the drop waits.
        expect(saidText).toContain(`messages show ${thread?.id ?? ""}`);
    });
});

describe("a read as a person", () => {
    // A read pass for `person` with their pairing, straight at the receiver's door.
    const door = async (to: ReturnType<typeof receiving>, person: string, path: string, body?: object) => {
        const headers = await routedAs(to, "read", person);
        return json(
            to.app.request(`http://sandbox.test${path}`, body === undefined ? { headers } : { method: "POST", headers, body: JSON.stringify(body) }),
        );
    };

    const withTalks = async (): Promise<ReturnType<typeof receiving>> => {
        const to = receiving();
        await runAgentTurn(clientFor(to.app), { prompt: "plan the release", conversationId: "open-talk", isolated: true });
        await runAgentTurn(clientFor(to.app), { prompt: "my review notes", conversationId: "sealed-talk", isolated: true, private: true });
        return to;
    };

    test("never shows a private conversation to someone who is not its reader, a maintainer included", async () => {
        const to = await withTalks();
        const roster = await door(to, "max@acme.test", "/account/read/agents");
        expect(roster).toMatchObject({ status: 200, body: { agents: [{ id: "open-talk" }] } });
        expect(roster.body["agents"]).toHaveLength(1);
        expect((await door(to, "max@acme.test", "/account/read/agents/sealed-talk?transcript=1")).status).toBe(404);
        expect((await door(to, "max@acme.test", "/account/read/agents/sealed-talk/bundle")).status).toBe(404);
        expect(await door(to, "max@acme.test", "/account/read/agents/open-talk?transcript=1")).toMatchObject({
            status: 200,
            body: { agent: { id: "open-talk" } },
        });
        // Its own reader reads it.
        expect((await door(to, ADA, "/account/read/agents")).body["agents"]).toHaveLength(2);
    });

    test("refuses diagnostics below maintainer, and answers them for one", async () => {
        const to = await withTalks();
        expect(await door(to, ADA, "/account/read/diagnostics", { query: "restarts" })).toMatchObject({ status: 403, body: { code: "floor" } });
        expect(await door(to, "max@acme.test", "/account/read/diagnostics", { query: "restarts" })).toMatchObject({
            status: 200,
            body: { text: expect.any(String) },
        });
    });

    test("is refused without the pass's person paired", async () => {
        const to = await withTalks();
        const unpaired = await json(
            to.app.request("http://sandbox.test/account/read/agents", { headers: { [SANDBOX_PASS_HEADER]: passFor("read", ADA) } }),
        );
        expect(unpaired).toMatchObject({ status: 403, body: { code: "pairing" } });
    });
});
