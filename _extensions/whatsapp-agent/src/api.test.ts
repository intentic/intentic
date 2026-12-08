import { AgentApiError, createAgentApi, ERROR_CODES, keyRejected } from "./api.js";

// The Agent Platform as WhatsApp's manual describes it, stood in for at `fetch`: what each call sends, how a page reads,
// and which refusals are waited out and which stand.

interface Sent {
    readonly url: string;
    readonly method: string;
    readonly headers: Headers;
    readonly body: unknown;
}

const refusal = (status: number, code: number, details: string): Response =>
    Response.json({ error: { message: `(#${code}) refused`, type: "OAuthException", code, error_data: { messaging_product: "whatsapp", details }, fbtrace_id: "AW7b" } }, { status });

const harness = (answers: Array<(sent: Sent) => Response>) => {
    const sent: Sent[] = [];
    const waits: number[] = [];
    const api = createAgentApi("key-1", {
        fetch: async (url, init) => {
            const body: unknown = init.body === undefined || init.body === null || init.body instanceof FormData ? init.body : JSON.parse(String(init.body));
            const each: Sent = { url, method: init.method ?? "GET", headers: new Headers(init.headers), body };
            sent.push(each);
            const answer = answers.shift();
            return answer === undefined ? new Response(null, { status: 204 }) : answer(each);
        },
        wait: async (ms) => void waits.push(ms),
    });
    return { api, sent, waits };
};

const PAGE = {
    object: "whatsapp_agent_platform",
    entry: [
        {
            id: "123456789",
            changes: [
                {
                    field: "messages",
                    value: {
                        messaging_product: "whatsapp",
                        contacts: [{ wa_id: "user:509", profile: { name: "Alex" } }],
                        messages: [
                            { from: "user:509", id: "wamid.A", timestamp: "1736844652", type: "text", text: { body: "Hello agent" } },
                            { from: "user:509", id: "wamid.B", type: "image" },
                        ],
                        statuses: [{ id: "wamid.Z", status: "read", recipient_id: "user:509", timestamp: "1736844650" }],
                    },
                },
            ],
        },
    ],
    next_offset: 1287,
};

test("a poll sends the key as a bearer, and a page reads as its messages, names, agent and next offset", async () => {
    const { api, sent } = harness([() => Response.json(PAGE)]);
    const page = await api.updates({ offset: "1286", timeout: 25 });
    expect(sent[0]?.url).toBe("https://api.whatsapp.com/agent/v1/updates?limit=100&timeout=25&offset=1286");
    expect(sent[0]?.headers.get("authorization")).toBe("Bearer key-1");
    expect(page?.agentId).toBe("123456789");
    expect(page?.nextOffset).toBe("1287");
    expect(page?.names.get("user:509")).toBe("Alex");
    // The image without its timestamp or payload is one unreadable message, not a page that cannot be read.
    expect(page?.messages.map(({ id }) => id)).toEqual(["wamid.A"]);
    expect(page?.unreadable).toBe(1);
});

test("a poll that timed out with nothing new is a 204 with no body: nothing, and the same offset next time", async () => {
    const { api } = harness([() => new Response(null, { status: 204 })]);
    expect(await api.updates({ offset: "7", timeout: 25 })).toBeUndefined();
});

test("a send names the owner exactly as they came, in the shape WhatsApp asks for, and answers the wamid", async () => {
    const { api, sent } = harness([() => Response.json({ messaging_product: "whatsapp", contacts: [], messages: [{ id: "wamid.SENT" }] })]);
    expect(await api.sendText("user:509", "Hi!")).toBe("wamid.SENT");
    expect(sent[0]?.body).toEqual({ messaging_product: "whatsapp", to: "user:509", type: "text", text: { body: "Hi!" } });
    expect(sent[0]?.headers.get("content-type")).toBe("application/json");
});

test("a media send carries its handle under the field its type names", async () => {
    const { api, sent } = harness([() => Response.json({ messages: [{ id: "wamid.DOC" }] })]);
    await api.sendMedia("user:509", "document", "m-1", { caption: "Q3", filename: "report.pdf" });
    expect(sent[0]?.body).toEqual({ messaging_product: "whatsapp", to: "user:509", type: "document", document: { id: "m-1", caption: "Q3", filename: "report.pdf" } });
});

test("typing… is a read receipt with an indicator; without it, only the receipt", async () => {
    const { api, sent } = harness([() => Response.json({ success: true }), () => Response.json({ success: true })]);
    await api.markRead("wamid.A", true);
    await api.markRead("wamid.A", false);
    expect(sent.map(({ body }) => body)).toEqual([
        { messaging_product: "whatsapp", status: "read", message_id: "wamid.A", typing_indicator: { type: "text" } },
        { messaging_product: "whatsapp", status: "read", message_id: "wamid.A" },
    ]);
});

test("too many requests, or a send not accepted for delivery, is waited out and sent again", async () => {
    const { api, sent, waits } = harness([
        () => refusal(429, ERROR_CODES.rateLimited, "too many"),
        () => refusal(503, ERROR_CODES.notAccepted, "not accepted"),
        () => Response.json({ messages: [{ id: "wamid.LATE" }] }),
    ]);
    expect(await api.sendText("user:509", "eventually")).toBe("wamid.LATE");
    expect(sent).toHaveLength(3);
    expect(waits).toEqual([5_000, 15_000]);
});

test("a 500 on a send is not sent again: the message may already have gone out", async () => {
    const { api, sent } = harness([() => refusal(500, 2, "internal")]);
    const failure = await api.sendText("user:509", "once").catch((error: Error) => error);
    expect(failure).toBeInstanceOf(AgentApiError);
    expect(sent).toHaveLength(1);
});

// The refusal a call ends in; a call that succeeds fails the test.
const refusedBy = async (call: Promise<unknown>): Promise<AgentApiError> => {
    try {
        await call;
    } catch (error) {
        if (error instanceof AgentApiError) {
            return error;
        }
        throw error;
    }
    throw new Error("expected WhatsApp to refuse");
};

test("a refusal carries WhatsApp's code and details; a rejected key is told apart from everything else", async () => {
    const { api } = harness([() => refusal(400, ERROR_CODES.invalid, "Invalid OAuth access token"), () => refusal(403, ERROR_CODES.notCreator, "not the creator")]);
    const rejected = await refusedBy(api.updates({ timeout: 0 }));
    expect(rejected).toMatchObject({ status: 400, code: 100, detail: "Invalid OAuth access token" });
    expect(keyRejected(rejected)).toBe(true);
    const forbidden = await refusedBy(api.sendText("user:other", "hi"));
    expect(forbidden).toMatchObject({ status: 403, code: ERROR_CODES.notCreator });
    expect(keyRejected(forbidden)).toBe(false);
    expect(keyRejected(new AgentApiError(401, ERROR_CODES.unauthorized, "no header"))).toBe(true);
});

test("sends go out one at a time, in the order asked, even when the first is still waiting", async () => {
    const order: string[] = [];
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
        release = resolve;
    });
    const api = createAgentApi("key-1", {
        fetch: async (_url, init) => {
            // SAFETY: every call in this test is a text send, which the client always builds in this shape.
            const text = (JSON.parse(String(init.body)) as { text: { body: string } }).text.body;
            order.push(`start ${text}`);
            if (text === "first") {
                await held;
            }
            order.push(`end ${text}`);
            return Response.json({ messages: [{ id: text }] });
        },
    });
    const first = api.sendText("user:509", "first");
    const second = api.sendText("user:509", "second");
    await Promise.resolve();
    release();
    await Promise.all([first, second]);
    expect(order).toEqual(["start first", "end first", "start second", "end second"]);
});
