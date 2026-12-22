import { mkdtempSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Need } from "@intentic/sandbox-contract/schemas/needs";
import { sandboxIdFromToken } from "@intentic/sandbox-contract/tunnel-ids";
import { unstubbed } from "@intentic/testing";
import { z } from "zod";
import { createApp } from "../app.js";
import type { Services } from "../composition.js";
import { testConfig } from "../env.config.testing.js";
import { services } from "../harness/route-services.testing.js";
import { turnProof } from "../seams/workload-stamp.js";

// Sending to a sandbox its person is in, over HTTP: with no contact of theirs there nothing goes, and they are asked for one
// on a card, or told the target is too old to be a contact.

const SENDER_TOKEN = "connect-token-of-the-sender";
const RECEIVER = sandboxIdFromToken("connect-token-of-the-receiver") ?? "";
const HOME = "https://home.sbx.test";
const AGENT = { "x-intentic-agent": "agent-secret" };
const ADA = "ada@acme.test";

const AnswerSchema = z.looseObject({});
const json = async (response: Response | Promise<Response>) => {
    const answered = await response;
    return { status: answered.status, body: AnswerSchema.parse(await answered.json()) };
};

// The sending sandbox, whose owner is the person every send goes as (a conversation acting for nobody acts for its owner).
const sending = (person: { email: string }) => {
    const historyRoot = mkdtempSync(join(tmpdir(), "sender-history-"));
    const agentAuthDir = mkdtempSync(join(tmpdir(), "sender-auth-"));
    // The cards a send raised, by conversation: a need raised is all the sending side does about a missing contact.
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

// The platform's directory: the receiver, for whichever scope and person is asked.
let platform: Server | undefined;
let platformUrl = "";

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
                pass: "sp2.signed",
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
