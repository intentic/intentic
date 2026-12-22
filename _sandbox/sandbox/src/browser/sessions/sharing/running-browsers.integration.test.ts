import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { closeBrowserSession, idleBrowserSessionNames, openBrowserSession } from "../browser-sessions.js";
import { type AgentBrowser, endLeftBrowsers, listRunning } from "./running-browsers.js";

// Which of the agents' browsers a clean-up ends, with stand-ins for the browsers: a DevTools door that answers, and a
// record of what each was told. profile-takeover's own suite closes real ones.

const IDLE_MS = 60_000;

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
    for (const cleanup of cleanups.splice(0).toReversed()) {
        await cleanup();
    }
});

interface StandIn {
    readonly port: number;
    readonly told: string[];
    // How long it has gone unused; undefined while a call is out.
    idleMs: number | undefined;
}

// `looked` runs as its Chromium is asked for, before the answer.
const browserOn = async (idleMs: number | undefined, looked: (browser: StandIn) => void = () => undefined): Promise<StandIn> => {
    const door = createServer((_request, response) => {
        looked(standIn);
        response.end("{}");
    });
    door.listen(0, "127.0.0.1");
    await once(door, "listening");
    cleanups.push(() => door.close());
    // SAFETY: a TCP server that is listening has an AddressInfo.
    const { port } = door.address() as AddressInfo;
    const standIn: StandIn = { port, told: [], idleMs };
    const browser: AgentBrowser = {
        conversationId: "one",
        idleMs: () => standIn.idleMs,
        onAnswered: () => () => undefined,
        end: async (reason) => {
            standIn.told.push(reason);
        },
    };
    cleanups.push(listRunning(port, browser));
    return standIn;
};

const windowOf = (sessionId: string, port: number): string => {
    const name = openBrowserSession({ sessionId, server: "web", port }) ?? "";
    cleanups.push(() => closeBrowserSession(name));
    return name;
};

test("a browser its conversation turned from is ended once it has rested, and the one its window is listed for is not", async () => {
    const left = await browserOn(IDLE_MS);
    const listed = await browserOn(IDLE_MS);
    // One window per conversation: driving the second browser replaces the first one's.
    windowOf("7a4e0e62-0000-4000-8000-000000000001", left.port);
    windowOf("7a4e0e62-0000-4000-8000-000000000001", listed.port);
    expect(await endLeftBrowsers(IDLE_MS, "it rested")).toBe(1);
    expect(left.told).toEqual(["it rested"]);
    expect(listed.told).toEqual([]);
});

test("one used lately, one with a call out, and one a call comes back to during the look are left alone", async () => {
    const recent = await browserOn(IDLE_MS - 1);
    const busy = await browserOn(undefined);
    const wanted = await browserOn(IDLE_MS, (browser) => (browser.idleMs = undefined));
    expect(await endLeftBrowsers(IDLE_MS, "it rested")).toBe(0);
    expect([recent.told, busy.told, wanted.told]).toEqual([[], [], []]);
});

test("a browser its agent closed has nothing left to end, and its agent nothing to be told", async () => {
    const { port, told } = await browserOn(IDLE_MS);
    await cleanups.splice(-2, 1)[0]?.();
    await expect(fetch(`http://127.0.0.1:${String(port)}/`)).rejects.toThrow();
    expect(await endLeftBrowsers(IDLE_MS, "it rested")).toBe(0);
    expect(told).toEqual([]);
});

test("a window is not idle while its browser has a call out, whatever its own clock says", async () => {
    const browser = await browserOn(undefined);
    const name = windowOf("7a4e0e62-0000-4000-8000-000000000002", browser.port);
    const later = Date.now() + 10 * IDLE_MS;
    expect(idleBrowserSessionNames(later, IDLE_MS)).not.toContain(name);
    browser.idleMs = IDLE_MS;
    expect(idleBrowserSessionNames(later, IDLE_MS)).toContain(name);
});

test("closing a window ends its browser and hands on why; a person's Close is the reason unless told another", async () => {
    const browser = await browserOn(0);
    const name = windowOf("7a4e0e62-0000-4000-8000-000000000003", browser.port);
    await closeBrowserSession(name, "it rested");
    windowOf("7a4e0e62-0000-4000-8000-000000000003", browser.port);
    await closeBrowserSession(name);
    expect(browser.told).toEqual(["it rested", "a person closed its window"]);
});
