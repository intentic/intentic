import type { PrivacyShieldPolicy } from "@intentic/sandbox-contract/schemas/privacy";
import { Hono } from "hono";
import type { AppEnv } from "../../app-env.js";
import { coinedTokenHooks, takeCoinedCall } from "../gateway/coined-calls.js";
import { createGatewayRoute } from "../gateway/gateway-route.js";
import { privacySliceFake } from "../privacy-slice.testing.js";
import { tokenOf } from "../tokens.js";

// The gateway end to end, over the real shield (detectors, vault, masker, wire walkers) and a stand-in provider: what the
// provider is sent, what the runtime gets back, and what the log keeps. The provider must never read a value the shield
// found; the runtime must get every value back; and nothing the shield could not read may leave.

const PESEL = "44051401458";
const PERSON = "Jan Kowalski";

interface Upstream {
    readonly fetch: typeof fetch;
    readonly seen: { url: string; body: string; headers: Headers }[];
}

// Answers like the provider would: the request's own text echoed back as the model's reply, streamed or whole.
const upstream = (answer: (body: string) => Response): Upstream => {
    const seen: { url: string; body: string; headers: Headers }[] = [];
    return {
        seen,
        fetch: (async (input: string | URL | Request, init?: RequestInit) => {
            const body = init?.body === undefined || init.body === null ? "" : new TextDecoder().decode(init.body as Uint8Array);
            seen.push({ url: String(input), body, headers: new Headers(init?.headers) });
            return answer(body);
        }) as typeof fetch,
    };
};

const sse = (events: readonly { readonly event: string; readonly data: unknown }[]): Response =>
    new Response(events.map(({ event, data }) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`).join(""), {
        headers: { "content-type": "text/event-stream" },
    });

// A model answer that repeats the last token it was sent (the tool result's), as text and inside a tool call's input.
const echoTokens = (body: string): Response => {
    const token = [...body.matchAll(/⟦[A-Z_]+_\d+⟧/gu)].at(-1)?.[0] ?? "nothing";
    return sse([
        { event: "message_start", data: { type: "message_start", message: { id: "m", type: "message", role: "assistant", content: [] } } },
        { event: "content_block_start", data: { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } } },
        {
            event: "content_block_delta",
            data: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: `Found ${token.slice(0, 5)}` } },
        },
        { event: "content_block_delta", data: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: `${token.slice(5)}.` } } },
        { event: "content_block_stop", data: { type: "content_block_stop", index: 0 } },
        {
            event: "content_block_start",
            data: { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "t", name: "Bash", input: {} } },
        },
        {
            event: "content_block_delta",
            data: {
                type: "content_block_delta",
                index: 1,
                delta: { type: "input_json_delta", partial_json: `{"command": "grep '${token}' people.csv"}` },
            },
        },
        { event: "content_block_stop", data: { type: "content_block_stop", index: 1 } },
        { event: "message_stop", data: { type: "message_stop" } },
    ]);
};

const request = (text: string) => ({
    model: "claude-opus-5",
    system: "You are a coding agent.",
    messages: [
        { role: "user", content: "Who is in the file?" },
        { role: "assistant", content: [{ type: "tool_use", id: "t0", name: "Bash", input: { command: "cat people.csv" } }] },
        { role: "user", content: [{ type: "tool_result", tool_use_id: "t0", content: text }] },
    ],
    stream: true,
});

const harness = async (policy: Partial<PrivacyShieldPolicy>, provider: string, answer: (body: string) => Response = echoTokens) => {
    const fake = privacySliceFake({ policy });
    const fakeUpstream = upstream(answer);
    const app = new Hono<AppEnv>();
    const warnings: string[] = [];
    app.all(
        "/privacy/gateway/:session/*",
        createGatewayRoute({ shield: fake.privacyShield, warn: (message) => warnings.push(message), fetch: fakeUpstream.fetch }),
    );
    const base = await fake.privacyShield.baseUrlFor({ provider, upstream: "https://api.anthropic.com", conversationId: "c-1" });
    const send = (path: string, body: unknown, headers: Record<string, string> = {}) =>
        app.request(`${new URL(base ?? "http://127.0.0.1:9/privacy/gateway/none").pathname}${path}`, {
            method: "POST",
            headers: { "content-type": "application/json", authorization: "Bearer sk-oauth", ...headers },
            body: JSON.stringify(body),
        });
    return { fake, provider: fakeUpstream, send, base, warnings };
};

// The concatenated text deltas and the tool input JSON, as a runtime assembles them.
const assembled = async (response: Response): Promise<{ text: string; input: string }> => {
    const raw = await response.text();
    let text = "";
    let input = "";
    for (const block of raw.split("\n\n")) {
        const data = block.split("\n").find((line) => line.startsWith("data: "));
        if (data === undefined) {
            continue;
        }
        const event = JSON.parse(data.slice(6)) as { type: string; delta?: { type: string; text?: string; partial_json?: string } };
        if (event.type === "content_block_delta" && event.delta?.type === "text_delta") {
            text += event.delta.text ?? "";
        }
        if (event.type === "content_block_delta" && event.delta?.type === "input_json_delta") {
            input += event.delta.partial_json ?? "";
        }
    }
    return { text, input };
};

describe("masking for an untrusted provider", () => {
    test("the provider reads tokens, the runtime gets the values back, and the log keeps kinds, counts and tokens only", async () => {
        const { fake, provider, send } = await harness({ mode: "on" }, "claude");
        const response = await send("/v1/messages?beta=true", request(`id|name|pesel\n1|${PERSON}|${PESEL}\n`));
        expect(response.status).toBe(200);
        const [sent] = provider.seen;
        expect(sent?.url).toBe("https://api.anthropic.com/v1/messages?beta=true");
        // The runtime's own credential travels as it came.
        expect(sent?.headers.get("authorization")).toBe("Bearer sk-oauth");
        expect(sent?.body).not.toContain(PESEL);
        expect(sent?.body).not.toContain(PERSON);
        expect(sent?.body).toContain("⟦NATIONAL_ID_1⟧");
        expect(sent?.body).toContain("brackets, label and number");
        // The note's own examples are no token anybody was given.
        expect(sent?.body).not.toMatch(/⟦PERSON_\d+⟧ or/u);
        const { text, input } = await assembled(response);
        expect(text).not.toContain("⟦");
        expect(JSON.parse(input)).toEqual({ command: expect.stringMatching(new RegExp(`grep '(${PERSON}|${PESEL})' people.csv`, "u")) as unknown });
        const [entry] = fake.privacyLedger.entries;
        expect(entry).toMatchObject({ provider: "claude", trusted: false, action: "masked", protocol: "anthropic", conversationId: "c-1" });
        expect(entry?.counts["national-id"]).toBe(1);
        // What the number became, and the row it sat in as the provider read it.
        const token = tokenOf("NATIONAL_ID", 1);
        expect(entry?.replacements).toContainEqual({ token, class: "national-id", excerpt: expect.stringContaining(`|${token}`) as string });
        expect(JSON.stringify(fake.privacyLedger.entries)).not.toContain(PESEL);
    });

    test("the same conversation masks to the same bytes on its next request, so the provider's cache holds", async () => {
        const { provider, send } = await harness({ mode: "on" }, "claude");
        await send("/v1/messages", request(`${PERSON}, PESEL ${PESEL}`));
        await send("/v1/messages", request(`${PERSON}, PESEL ${PESEL}`));
        expect(provider.seen[0]?.body).toBe(provider.seen[1]?.body);
    });

    // 2026-12-02: a name learned mid-conversation re-masked what the provider had already read, and the next request
    // missed its cache back to the instructions (sent-forms.ts).
    test("what the conversation already sent goes again as it went after the vault learns a value in it, and new text is masked with it", async () => {
        const learned = "Qzarnwick Teodorski";
        const { fake, provider, send } = await harness({ mode: "on" }, "claude");
        const listing = `call summary, ${learned}, final`;
        await send("/v1/messages", request(listing));
        await fake.privacyShield.vault.load();
        fake.privacyShield.vault.tokenFor(learned, "person-name");
        await send("/v1/messages", request(listing));
        await send("/v1/messages", request(`${learned} called back`));
        expect(provider.seen[0]?.body).toContain(learned);
        expect(provider.seen[1]?.body).toBe(provider.seen[0]?.body);
        expect(provider.seen[2]?.body).not.toContain(learned);
    });

    test("a request on a path no walker knows is refused, not sent as it came", async () => {
        const { provider, send, fake } = await harness({ mode: "on" }, "claude");
        const response = await send("/v1/unknown", { text: `PESEL ${PESEL}` });
        expect(response.status).toBe(400);
        expect(provider.seen).toHaveLength(0);
        expect(fake.privacyLedger.entries[0]?.action).toBe("refused");
    });
});

describe("what passes untouched", () => {
    test("a trusted provider reads the request as it came", async () => {
        const { provider, send, fake } = await harness({ mode: "on", trusted: ["claude"] }, "claude");
        await send("/v1/messages", request(`${PERSON} ${PESEL}`));
        expect(provider.seen[0]?.body).toContain(PESEL);
        expect(fake.privacyLedger.entries[0]).toMatchObject({ action: "passed", trusted: true });
    });

    // The session carries its conversation, so a grant made for one reads the same here as at the turn's door.
    test("a provider trusted in this conversation alone reads it as it came, and is masked in any other", async () => {
        const grant = { mode: "on" as const, conversations: [{ conversationId: "c-1", provider: "claude" }] };
        const granted = await harness(grant, "claude");
        await granted.send("/v1/messages", request(`${PERSON} ${PESEL}`));
        expect(granted.provider.seen[0]?.body).toContain(PESEL);
        expect(granted.fake.privacyLedger.entries[0]).toMatchObject({ action: "passed", trusted: true, conversationId: "c-1" });
        const elsewhere = await harness({ mode: "on", conversations: [{ conversationId: "c-2", provider: "claude" }] }, "claude");
        await elsewhere.send("/v1/messages", request(`${PERSON} ${PESEL}`));
        expect(elsewhere.provider.seen[0]?.body).not.toContain(PESEL);
    });

    test("watching sends the request as it came and records what it would have masked", async () => {
        const { provider, send, fake } = await harness({ mode: "watch" }, "claude");
        await send("/v1/messages", request(`${PERSON} ${PESEL}`));
        expect(provider.seen[0]?.body).toContain(PESEL);
        expect(fake.privacyLedger.entries[0]).toMatchObject({ action: "watched", trusted: false });
        expect(fake.privacyLedger.entries[0]?.counts["national-id"]).toBe(1);
    });

    // The one edit every mode makes to an Anthropic request: each tool schema's dialect line, which no model reads.
    test.each([
        ["watching", { mode: "watch" as const }],
        ["masking", { mode: "on" as const }],
        ["a trusted provider", { mode: "on" as const, trusted: ["claude"] }],
    ])("%s sends the tools without their dialect lines and everything else as it would have", async (_case, policy) => {
        const { provider, send } = await harness(policy, "claude");
        const schema = { type: "object", properties: { url: { type: "string" } } };
        await send("/v1/messages", { ...request("hello"), tools: [{ name: "open", input_schema: { $schema: "https://json-schema.org/draft/2020-12/schema", ...schema } }] });
        const sent: unknown = JSON.parse(provider.seen[0]?.body ?? "{}");
        expect(sent).toMatchObject({ tools: [{ name: "open", input_schema: schema }], messages: expect.arrayContaining([{ role: "user", content: "Who is in the file?" }]) });
        expect(provider.seen[0]?.body).not.toContain("$schema");
    });

    // Hop-by-hop headers describe the runtime's connection to the gateway and the provider's to it, never the request.
    test("hop-by-hop headers, and any the Connection header names, are not passed on either way", async () => {
        const answer = (): Response =>
            new Response("{}", { headers: { "content-type": "application/json", connection: "x-upstream-hop", "x-upstream-hop": "1", "x-kept": "yes" } });
        const { provider, send } = await harness({ mode: "on", trusted: ["claude"] }, "claude", answer);
        const response = await send("/v1/messages", request("hello"), {
            connection: "x-runtime-hop",
            "x-runtime-hop": "1",
            "proxy-authorization": "Basic cHJveHk6cGFzcw",
            te: "trailers",
            "x-kept": "yes",
        });
        const sent = provider.seen[0]?.headers;
        for (const name of ["connection", "x-runtime-hop", "proxy-authorization", "te"]) {
            expect(sent?.has(name)).toBe(false);
        }
        expect(sent?.get("x-kept")).toBe("yes");
        expect(sent?.get("authorization")).toBe("Bearer sk-oauth");
        expect(response.headers.has("x-upstream-hop")).toBe(false);
        expect(response.headers.get("x-kept")).toBe("yes");
    });

    test("with the shield off no gateway address is handed out at all", async () => {
        const { base } = await harness({ mode: "off" }, "claude");
        expect(base).toBeUndefined();
    });
});

test("a session nobody signed reaches nothing", async () => {
    const fake = privacySliceFake({ policy: { mode: "on" } });
    const app = new Hono<AppEnv>();
    app.all("/privacy/gateway/:session/*", createGatewayRoute({ shield: fake.privacyShield, warn: () => undefined }));
    const response = await app.request("/privacy/gateway/forged.session/v1/messages", { method: "POST", body: "{}" });
    expect(response.status).toBe(404);
});

// A model answer that is one tool call with this input, whatever it was sent.
const toolCall = (id: string, input: Record<string, string>) => (): Response =>
    sse([
        { event: "message_start", data: { type: "message_start", message: { id: "m", type: "message", role: "assistant", content: [] } } },
        {
            event: "content_block_start",
            data: { type: "content_block_start", index: 0, content_block: { type: "tool_use", id, name: "Write", input: {} } },
        },
        {
            event: "content_block_delta",
            data: { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify(input) } },
        },
        { event: "content_block_stop", data: { type: "content_block_stop", index: 0 } },
        { event: "message_stop", data: { type: "message_stop" } },
    ]);

// A turn in which the model wrote a file, and the request after it, which sends that call back.
const afterWrite = (content: string, result = "File created") => ({
    model: "claude-opus-5",
    messages: [
        { role: "user", content: "Generate sample contracts." },
        { role: "assistant", content: [{ type: "tool_use", id: "w1", name: "Write", input: { file_path: "/tmp/gen/common.py", content } }] },
        { role: "user", content: [{ type: "tool_result", tool_use_id: "w1", content: result }] },
    ],
    stream: true,
});

const MADE_UP = 'BURMISTRZ = "Andrzej Sosnowski"';

describe("what the model wrote itself", () => {
    test("a name it made up goes back to it as it wrote it, and the vault gives it no token", async () => {
        const { fake, provider, send } = await harness({ mode: "on" }, "claude");
        await send("/v1/messages", afterWrite(MADE_UP));
        expect(provider.seen[0]?.body).toContain("Andrzej Sosnowski");
        expect(await fake.privacyShield.vault.counts()).toEqual({ tokens: 0, known: 0 });
        // The same words in a tool's output are the owner's data, and masked.
        await send("/v1/messages", afterWrite("print()", MADE_UP));
        expect(provider.seen[1]?.body).not.toContain("Andrzej Sosnowski");
    });

    test("a value it wrote back from a token goes back as that token", async () => {
        const { provider, send } = await harness({ mode: "on" }, "claude");
        await send("/v1/messages", request(`${PERSON}, PESEL ${PESEL}`));
        await send("/v1/messages", afterWrite(`PESEL = "${PESEL}"`));
        expect(provider.seen[1]?.body).not.toContain(PESEL);
        expect(provider.seen[1]?.body).toContain(`PESEL = \\"${tokenOf("NATIONAL_ID", 1)}\\"`);
    });
});

describe("a token the model made up", () => {
    test("stays as written, its call is refused before it runs, and the log names it", async () => {
        const id = "toolu_coined_1";
        const { send, warnings } = await harness({ mode: "on" }, "claude", toolCall(id, { content: `${tokenOf("NATIONAL_ID", 1)} ⟦PERSON_25⟧` }));
        const { input } = await assembled(await send("/v1/messages", request(`PESEL ${PESEL}`)));
        expect(JSON.parse(input)).toEqual({ content: `${PESEL} ⟦PERSON_25⟧` });
        expect(warnings.join("\n")).toContain("⟦PERSON_25⟧");
        const [hook] = coinedTokenHooks().PreToolUse[0]?.hooks ?? [];
        const answer = JSON.stringify(
            await hook?.({
                hook_event_name: "PreToolUse",
                tool_name: "Write",
                tool_input: {},
                tool_use_id: id,
                session_id: "s",
                transcript_path: "",
                cwd: "/",
            }),
        );
        expect(answer).toContain('"permissionDecision":"deny"');
        expect(answer).toContain("⟦PERSON_25⟧");
        // Asked once: the refusal took it off.
        expect(takeCoinedCall(id)).toBeUndefined();
    });

    test("never reads back a value the vault holds for that number from another request", async () => {
        const id = "toolu_coined_2";
        const { send } = await harness({ mode: "on" }, "claude", toolCall(id, { content: `Pracownik: ${tokenOf("PERSON", 1)}` }));
        // The vault gives PERSON_1 to a real person here...
        await send("/v1/messages", request(`id|name\n1|${PERSON}\n`));
        takeCoinedCall(id);
        // ...and a later request that never carried it cannot have it written back.
        const { input } = await assembled(await send("/v1/messages", afterWrite("print()")));
        expect(input).not.toContain(PERSON);
        expect(JSON.parse(input)).toEqual({ content: `Pracownik: ${tokenOf("PERSON", 1)}` });
        expect(takeCoinedCall(id)).toEqual([tokenOf("PERSON", 1)]);
    });
});

// What a stop pressed while a turn is still being prepared relies on: the gateway is where its first request is seen going.
describe("a turn's request, asked about as it goes", () => {
    const asking = async (may: boolean, session: { readonly run?: string }) => {
        const fake = privacySliceFake({ policy: { mode: "on" } });
        const provider = upstream(echoTokens);
        const asked: string[] = [];
        const app = new Hono<AppEnv>();
        app.all(
            "/privacy/gateway/:session/*",
            createGatewayRoute({
                shield: fake.privacyShield,
                warn: () => undefined,
                fetch: provider.fetch,
                leaves: (conversationId, run) => {
                    asked.push(`${conversationId} ${run} ${provider.seen.length}`);
                    return may;
                },
            }),
        );
        const base = await fake.privacyShield.baseUrlFor({ provider: "claude", upstream: "https://api.anthropic.com", conversationId: "c-1", ...session });
        const answer = await app.request(`${new URL(base ?? "").pathname}/v1/messages`, {
            method: "POST",
            headers: { "content-type": "application/json", authorization: "Bearer sk-oauth" },
            body: JSON.stringify(request("nothing private")),
        });
        return { asked, sent: provider.seen.length, status: answer.status };
    };

    test("goes once its run may leave, and the run hears before the provider does", async () => {
        expect(await asking(true, { run: "run-1" })).toEqual({ asked: ["c-1 run-1 0"], sent: 1, status: 200 });
    });

    test("never reaches the provider when its run was called back", async () => {
        expect(await asking(false, { run: "run-1" })).toEqual({ asked: ["c-1 run-1 0"], sent: 0, status: 499 });
    });

    test("is nobody's turn when the session names no run, and goes", async () => {
        expect(await asking(false, {})).toEqual({ asked: [], sent: 1, status: 200 });
    });
});
