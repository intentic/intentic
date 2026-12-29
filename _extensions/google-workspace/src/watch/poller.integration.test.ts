import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CATCH_UP_MAX, type DaemonClient, type GatewayCtx, type ListenerMessage } from "@intentic/connector-runtime";
import { unstubbed } from "@intentic/testing";
import { SETTLES, waitFor } from "@intentic/testing/bun";
import type { Connection } from "../google/accounts.js";
import type { Session } from "../google/session.js";
import { startWatcher } from "./poller.js";
import { watermarkPath, writeWatermark } from "./watermark.js";

const connection: Connection = { name: "work", email: "me@example.com", access: "read", mode: "user", credential: undefined, problem: undefined };
const session: Session = { connection, token: async () => "token", refresh: async () => "token" };

let stateDir = "";
const realFetch = globalThis.fetch;

beforeEach(async () => {
    stateDir = await mkdtemp(join(tmpdir(), "google-poller-"));
});

afterEach(async () => {
    globalThis.fetch = realFetch;
    await rm(stateDir, { recursive: true, force: true });
});

const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

interface Heard {
    readonly ctx: GatewayCtx;
    readonly told: string[];
    readonly warned: string[];
}

const listening = (dispatch: (message: ListenerMessage) => void = () => {}): Heard => {
    const told: string[] = [];
    const warned: string[] = [];
    return {
        told,
        warned,
        ctx: {
            api: unstubbed<GatewayCtx["api"]>("api", { stateDir }),
            unsent: unstubbed<GatewayCtx["unsent"]>("unsent", {}),
            daemon: unstubbed<DaemonClient<{ readonly provider: string }>>("daemon", {
                dispatch: async (message: ListenerMessage) => {
                    dispatch(message);
                    told.push(message.id);
                },
            }),
            workspaceRoot: stateDir,
            log: { info: () => {}, warn: (_fields: object, line: string) => warned.push(line), error: () => {} },
        },
    };
};

const marked = async (): Promise<unknown> => JSON.parse(await readFile(watermarkPath(stateDir, connection.name), "utf8"));

const ONCE = { mailIntervalMs: 3_600_000, calendarIntervalMs: 3_600_000 };
const mail = (id: string) => ({ id, threadId: id, labelIds: ["INBOX"], snippet: "Hello", payload: { headers: [{ name: "Subject", value: id }] } });

// Gmail with new mail since cursor 100, one answer per message; every other call finds nothing.
const gmail = (ids: readonly string[], answer: (id: string) => Response): void => {
    globalThis.fetch = (async (input: string | URL | Request) => {
        const { pathname } = new URL(String(input));
        if (pathname.endsWith('/history')) {
            return json({ historyId: "200", history: [{ messagesAdded: ids.map((id) => ({ message: { id, labelIds: ["INBOX"] } })) }] });
        }
        const message = /\/messages\/([^/]+)$/.exec(pathname)?.[1];
        return message === undefined ? json({ items: [] }) : answer(message);
    }) as typeof fetch;
};

const pass = async (heard: Heard, settled: () => void | Promise<void>): Promise<void> => {
    const watcher = startWatcher(heard.ctx, connection, session, () => {}, ONCE);
    try {
        await waitFor(settled, SETTLES);
    } finally {
        watcher.stop();
    }
};

// Bug: the cursor was saved before the batch was fetched, so a single failed fetch lost every message in it for good.
test("mail whose fetch failed is told on the next poll, and what was told before it is not told again", async () => {
    await writeWatermark(watermarkPath(stateDir, connection.name), { historyId: "100" });
    const failing = listening();
    gmail(["m1", "m2", "m3"], (id) => (id === "m2" ? json({ error: { message: "bad gateway" } }, 400) : json(mail(id))));
    await pass(failing, () => expect(failing.warned).toEqual(["google mail poll failed"]));
    expect(failing.told).toEqual(["m1"]);
    expect(await marked()).toMatchObject({ historyId: "100", told: ["m1"] });

    const again = listening();
    gmail(["m1", "m2", "m3", "m4"], (id) => json(mail(id)));
    await pass(again, async () => expect(await marked()).toMatchObject({ historyId: "200" }));
    expect(again.told).toEqual(["m2", "m3", "m4"]);
    expect(await marked()).not.toHaveProperty("told");
});

test("a message deleted before it was read holds up nothing after it", async () => {
    await writeWatermark(watermarkPath(stateDir, connection.name), { historyId: "100" });
    const heard = listening();
    gmail(["m1", "gone", "m3"], (id) => (id === "gone" ? json({ error: { message: "Requested entity was not found." } }, 404) : json(mail(id))));
    await pass(heard, async () => expect(await marked()).toMatchObject({ historyId: "200" }));
    expect(heard.told).toEqual(["m1", "m3"]);
});

test("after a long pause only the newest mail is told", async () => {
    await writeWatermark(watermarkPath(stateDir, connection.name), { historyId: "100" });
    const heard = listening();
    gmail(
        Array.from({ length: CATCH_UP_MAX + 2 }, (_, index) => `m${index}`),
        (id) => json(mail(id)),
    );
    await pass(heard, async () => expect(await marked()).toMatchObject({ historyId: "200" }));
    expect(heard.told).toHaveLength(CATCH_UP_MAX);
    expect(heard.told[0]).toBe("m2");
    expect(heard.warned).toEqual(["gmail catch-up capped to the newest messages"]);
});

test("a meeting already told is not told again when a later one fails", async () => {
    const start = new Date(Date.now() + 5 * 60_000).toISOString();
    globalThis.fetch = (async (input: string | URL | Request) =>
        json(String(input).includes("/calendars/") ? { items: ["e1", "e2"].map((id) => ({ id, summary: id, start: { dateTime: start } })) } : { historyId: "1" })) as typeof fetch;
    const failing = listening(({ id }) => {
        if (id === "e2") {
            throw new Error("the daemon is restarting");
        }
    });
    await pass(failing, () => expect(failing.warned).toEqual(["google calendar poll failed"]));
    expect(failing.told).toEqual(["e1"]);
    const again = listening();
    await pass(again, () => expect(again.told).toEqual(["e2"]));
});

test("a new mail came in as the address Gmail vouched for, and as a claim where it did not", async () => {
    await writeWatermark(watermarkPath(stateDir, connection.name), { historyId: "100" });
    const results: Record<string, string> = {
        real: "mx.google.com; dkim=pass header.i=@acme.dev; dmarc=pass header.from=acme.dev",
        forged: "mx.google.com; dkim=pass header.i=@evil.example; dmarc=fail header.from=acme.dev",
    };
    gmail(Object.keys(results), (id) =>
        json({ ...mail(id), payload: { headers: [{ name: "Authentication-Results", value: results[id] }, { name: "From", value: "Ada <ada@acme.dev>" }] } }),
    );
    const cameInAs: Record<string, string[]> = {};
    const heard = listening(({ id, parameters = [] }) => {
        cameInAs[id] = parameters.map(({ name, value }) => `${name}=${value}`);
    });
    await pass(heard, () => expect(heard.told).toEqual(["real", "forged"]));
    expect(cameInAs).toEqual({
        real: ["mail.address=ada@acme.dev", "mail.domain=acme.dev"],
        forged: ["mail.claimed-address=ada@acme.dev", "mail.claimed-domain=acme.dev"],
    });
});

test("a mail poll slower than its interval is never overlapped by the next tick", async () => {
    await writeWatermark(watermarkPath(stateDir, connection.name), { historyId: "100" });
    let historyCalls = 0;
    let releaseHistory: (response: Response) => void = () => {};
    globalThis.fetch = (async (input: string | URL | Request) => {
        const url = String(input);
        // "/history" is Gmail's history API in a stubbed fetch, not the daemon's history root
        if (url.includes("/history")) {
            historyCalls += 1;
            return await new Promise<Response>((resolve) => {
                releaseHistory = resolve;
            });
        }
        return json({ items: [] });
    }) as typeof fetch;
    const watcher = startWatcher(listening().ctx, connection, session, () => {}, { mailIntervalMs: 5, calendarIntervalMs: 3_600_000 });
    try {
        // Twenty intervals pass while the first history call hangs: each tick joins it instead of starting another.
        await waitFor(() => expect(historyCalls).toBe(1), SETTLES);
        await new Promise((resolve) => setTimeout(resolve, 100));
        expect(historyCalls).toBe(1);
        releaseHistory(json({ history: [], historyId: "101" }));
        // Once it settles, the next tick polls again. Waited for rather than slept on: a loaded CI runner took
        // longer than a fixed 50 ms to run the tick (run 41212535094).
        await waitFor(() => expect(historyCalls).toBe(2), SETTLES);
    } finally {
        watcher.stop();
        releaseHistory(json({ history: [], historyId: "102" }));
    }
});
