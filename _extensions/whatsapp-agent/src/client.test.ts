import { waitFor } from "@intentic/testing/bun";
import { AgentApiError, ERROR_CODES, type UpdatesPage } from "./api.js";
import { type AgentRecords, FatalAgentError, FIRST_RUN_GRACE_MS, fingerprintOf, openAgentConnection, pollFailure, STALE_AFTER_MS } from "./client.js";

// Where an agent's polling starts and what it writes down, with the Agent Platform stood in for at `fetch`: a key never
// polled reads from the start of what WhatsApp kept, a known one resumes where it stood, and a rejected key fails the
// connect with the sentence that fixes it.

const KEY = "key-1";
const NOW = 1_765_000_000_000;

const memoryRecords = (initial: AgentRecords = {}) => {
    let stored = initial;
    return {
        stored: () => stored,
        document: {
            read: async () => stored,
            update: async (change: (current: AgentRecords) => AgentRecords) => {
                stored = change(stored);
                return stored;
            },
        },
    };
};

const page = (nextOffset: number, messages: object[] = []) =>
    Response.json({ object: "whatsapp_agent_platform", entry: [{ id: "42", changes: [{ field: "messages", value: { contacts: [{ wa_id: "user:509", profile: { name: "Alex" } }], messages, statuses: [] } }] }], next_offset: nextOffset });

const text = (id: string, seconds: number) => ({ from: "user:509", id, timestamp: String(seconds), type: "text", text: { body: id } });

// Answers polls in order from `answers`, then holds every further poll open until the connection aborts it.
const platform = (answers: Array<() => Response>) => {
    const polls: URL[] = [];
    const fetch = async (url: string, init: RequestInit): Promise<Response> => {
        polls.push(new URL(url));
        const answer = answers.shift();
        if (answer !== undefined) {
            return answer();
        }
        return new Promise<Response>((_resolve, reject) => {
            init.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
        });
    };
    return { polls, fetch };
};

test("a key never polled reads from the start of what WhatsApp kept, answering only the last few minutes of it", async () => {
    const records = memoryRecords();
    const { polls, fetch } = platform([() => page(5, [text("wamid.OLD", NOW / 1_000 - 3_600), text("wamid.HELLO", NOW / 1_000 - 60)])]);
    const connection = await openAgentConnection({ slotId: "whatsapp-agent", apiKey: KEY, records: records.document, now: () => NOW, api: { fetch } });
    expect(polls[0]?.searchParams.get("offset")).toBe("0");
    expect(polls[0]?.searchParams.get("timeout")).toBe("0");
    expect(connection.answersFrom()).toBe(NOW - FIRST_RUN_GRACE_MS);

    const pages: UpdatesPage[] = [];
    connection.listen((each) => void pages.push(each), () => {}, () => {});
    await waitFor(() => expect(polls).toHaveLength(2));
    // The first page is handed on, and the long poll after it starts where that page ended.
    expect(pages.map((each) => each.messages.map(({ id }) => id))).toEqual([["wamid.OLD", "wamid.HELLO"]]);
    expect(polls[1]?.searchParams.get("offset")).toBe("5");
    expect(polls[1]?.searchParams.get("timeout")).toBe("25");
    await waitFor(() => expect(records.stored()[fingerprintOf(KEY)]).toMatchObject({ offset: "5", agentId: "42", creator: "user:509", creatorName: "Alex", heardAt: NOW }));
    expect(connection.creator()).toBe("user:509");
    connection.close();
});

test("a known key resumes where it stood, answering what arrived meanwhile up to a day back", async () => {
    const records = memoryRecords({ [fingerprintOf(KEY)]: { offset: "900", creator: "user:509" } });
    const { polls, fetch } = platform([() => new Response(null, { status: 204 })]);
    const connection = await openAgentConnection({ slotId: "whatsapp-agent", apiKey: KEY, records: records.document, now: () => NOW, api: { fetch } });
    expect(polls[0]?.searchParams.get("offset")).toBe("900");
    expect(connection.answersFrom()).toBe(NOW - STALE_AFTER_MS);
    expect(connection.creator()).toBe("user:509");
    connection.listen(() => {}, () => {}, () => {});
    // A 204 carries no offset: the next poll asks from the same place.
    await waitFor(() => expect(polls[1]?.searchParams.get("offset")).toBe("900"));
    connection.close();
});

test("a rejected key fails the connect as fatal, naming where a fresh one is", async () => {
    const { fetch } = platform([() => Response.json({ error: { code: ERROR_CODES.invalid, message: "Invalid OAuth access token" } }, { status: 400 })]);
    const opening = openAgentConnection({ slotId: "whatsapp-agent", apiKey: KEY, records: memoryRecords().document, api: { fetch } });
    expect(await opening.catch((error: Error) => error)).toBeInstanceOf(FatalAgentError);
    await expect(opening).rejects.toThrow(/Chat info → API key/u);
});

test("a removed card's record goes with it, so the same key added again starts afresh", async () => {
    const records = memoryRecords({ other: { offset: "1" } });
    const { fetch } = platform([() => new Response(null, { status: 204 })]);
    const connection = await openAgentConnection({ slotId: "whatsapp-agent", apiKey: KEY, records: records.document, api: { fetch } });
    await waitFor(() => expect(Object.keys(records.stored())).toContain(fingerprintOf(KEY)));
    await connection.forget();
    expect(Object.keys(records.stored())).toEqual(["other"]);
    expect(connection.alive()).toBe(false);
});

test("one replaced poll is waited out; a run of them is another program holding the key", () => {
    const replaced = new AgentApiError(409, ERROR_CODES.pollReplaced, "A newer poll replaced this one");
    expect(pollFailure(replaced, 1, 1_000)).toEqual({ waitMs: 1_000 });
    const outcome = pollFailure(replaced, 4, 1_000);
    expect("fatal" in outcome && outcome.fatal.message).toContain("same API key");
    expect(pollFailure(new AgentApiError(429, ERROR_CODES.rateLimited, "slow down", 9_000), 0, 1_000)).toEqual({ waitMs: 9_000 });
    expect("fatal" in pollFailure(new AgentApiError(401, ERROR_CODES.unauthorized, "no header"), 0, 1_000)).toBe(true);
    expect(pollFailure(new Error("ECONNRESET"), 0, 2_000)).toEqual({ waitMs: 2_000 });
});

test("a key rejected mid-life ends the loop once, as fatal, with the connection already closed", async () => {
    const { fetch } = platform([() => new Response(null, { status: 204 }), () => Response.json({ error: { code: ERROR_CODES.unauthorized } }, { status: 401 })]);
    const connection = await openAgentConnection({ slotId: "whatsapp-agent", apiKey: KEY, records: memoryRecords().document, api: { fetch } });
    const fatal: Error[] = [];
    connection.listen(() => {}, (error) => void fatal.push(error), () => {});
    await waitFor(() => expect(fatal).toHaveLength(1));
    expect(fatal[0]).toBeInstanceOf(FatalAgentError);
    expect(connection.alive()).toBe(false);
});
