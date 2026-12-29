import { EventEmitter } from "node:events";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Logger } from "@intentic/connector-runtime";
import { SETTLES, waitFor } from "@intentic/testing/bun";
import * as baileys from "baileys";
import type { WhatsAppConnection } from "./client.js";
import type { WaRawMessage } from "./types.js";

/* WHAT THE GATEWAY ASKS WHATSAPP FOR BEYOND WHAT IT IS SENT: a chat's older messages, asked of the phone, and the
 * address book of a session that synced before the store existed. Baileys' socket is the one thing stood in for; the
 * session's key files and the store are the real ones, on disk. */

// The slice of baileys' socket these paths touch; what is emitted on `ev` is what WhatsApp sent.
class FakeSocket {
    readonly ev = new EventEmitter();
    readonly ws = new EventEmitter();
    readonly user = { id: "4915100000001:5@s.whatsapp.net" };
    readonly fetchMessageHistory = jest.fn(async (..._asked: unknown[]) => "request-1");
    readonly resyncAppState = jest.fn(async (..._asked: unknown[]): Promise<void> => undefined);
    readonly sendMessage = jest.fn(async (..._sent: unknown[]): Promise<undefined> => undefined);
    readonly end = jest.fn();
    constructor(readonly auth: baileys.AuthenticationState) {}
}

let sockets: FakeSocket[] = [];
jest.doMock("baileys", () => ({
    ...baileys,
    default: (config: { auth: baileys.AuthenticationState }) => {
        const socket = new FakeSocket(config.auth);
        sockets.push(socket);
        return socket;
    },
    fetchLatestWaWebVersion: async () => ({ version: [2, 3000, 1], isLatest: true }),
}));
const { closeWhatsAppConnection, openWhatsAppConnection } = await import("./client.js");

const CHAT = "85512345678@s.whatsapp.net";
const CONTACTS = "critical_unblock_low";
const VERSION_FILE = `app-state-sync-version-${CONTACTS}.json`;

const message = (id: string, ts: number): WaRawMessage => ({
    key: { id, remoteJid: CHAT, fromMe: false },
    messageTimestamp: ts,
    message: { conversation: `text of ${id}` },
});

const sessionDirWith = async (creds: { accountSyncCounter: number }): Promise<string> => {
    const sessionDir = await mkdtemp(join(tmpdir(), "wa-session-"));
    await writeFile(join(sessionDir, "creds.json"), JSON.stringify({ registered: true, ...creds }));
    return sessionDir;
};

const opened = async (sessionDir: string, onMessage: (message: WaRawMessage) => void = () => undefined) => {
    const log = { info: jest.fn(), warn: jest.fn(), error: jest.fn() } satisfies Logger;
    const connection = await openWhatsAppConnection({
        capabilityId: "wa-1",
        phoneNumber: "+49 151 0000001",
        sessionDir,
        log,
        onMessage,
        onLoggedOut: () => undefined,
    });
    const socket = sockets.at(-1);
    if (socket === undefined) {
        throw new Error("opening a connection made no socket");
    }
    return { connection, log, socket };
};

// The connection reads open, and the fifteen seconds the recovery leaves its own first queries have passed.
const connectAndWait = (socket: FakeSocket): void => {
    jest.useFakeTimers();
    try {
        socket.ev.emit("connection.update", { connection: "open" });
        jest.advanceTimersByTime(15_000);
    } finally {
        jest.useRealTimers();
    }
};

beforeEach(() => {
    sockets = [];
});
afterEach(() => closeWhatsAppConnection("wa-1"));

describe("older messages", () => {
    const connected = async (): Promise<{ connection: WhatsAppConnection; socket: FakeSocket }> => {
        const { connection, socket } = await opened(await sessionDirWith({ accountSyncCounter: 0 }));
        socket.ev.emit("connection.update", { connection: "open" });
        return { connection, socket };
    };
    const idsOf = ({ messages }: Awaited<ReturnType<WhatsAppConnection["history"]>>): string[] => messages.map(({ id }) => id);

    it("are asked of the phone from the oldest one stored, and only for what is missing", async () => {
        const { connection, socket } = await connected();
        socket.ev.emit("messages.upsert", { type: "append", messages: [message("B", 200), message("C", 300)] });
        const read = connection.history(CHAT, 5);
        expect(socket.fetchMessageHistory.mock.calls).toEqual([[3, { remoteJid: CHAT, id: "B", fromMe: false }, 200_000]]);
        socket.ev.emit("messaging-history.set", { chats: [], contacts: [], messages: [message("A", 100)] });
        const answer = await read;
        expect([answer.fetch, idsOf(answer)]).toEqual(["answered", ["A", "B", "C"]]);
        // Enough stored: the phone is not asked.
        expect((await connection.history(CHAT, 3)).fetch).toBe("stored");
        // More wanted than one request may bring: asked for the most it may.
        void connection.history(CHAT, 200);
        expect(socket.fetchMessageHistory.mock.lastCall).toEqual([50, { remoteJid: CHAT, id: "A", fromMe: false }, 100_000]);
        socket.ev.emit("messaging-history.set", { chats: [], contacts: [], messages: [message("Z", 50)] });
    });

    it("are not asked for again once the phone answered that there are none", async () => {
        const { connection, socket } = await connected();
        socket.ev.emit("messages.upsert", { type: "append", messages: [message("A", 100)] });
        const read = connection.history(CHAT, 5);
        // The phone names the chat and brings nothing for it; another chat's answer is not this one's.
        socket.ev.emit("messaging-history.set", { chats: [{ id: "4915@s.whatsapp.net" }], contacts: [], messages: [] });
        socket.ev.emit("messaging-history.set", { chats: [{ id: CHAT }], contacts: [], messages: [] });
        expect((await read).fetch).toBe("answered");
        expect((await connection.history(CHAT, 5)).fetch).toBe("stored");
        expect(socket.fetchMessageHistory).toHaveBeenCalledTimes(1);
    });

    it("say so when the phone does not answer, or there is no message to count back from", async () => {
        const { connection, socket } = await connected();
        expect(await connection.history(CHAT, 5)).toEqual({ messages: [], fetch: "no-anchor" });
        socket.ev.emit("messages.upsert", { type: "append", messages: [message("A", 100)] });
        jest.useFakeTimers();
        const read = connection.history(CHAT, 5);
        jest.advanceTimersByTime(20_000);
        jest.useRealTimers();
        const answer = await read;
        expect([answer.fetch, idsOf(answer)]).toEqual(["timeout", ["A"]]);
        // A phone that was only offline is asked the next time.
        void connection.history(CHAT, 5);
        expect(socket.fetchMessageHistory).toHaveBeenCalledTimes(2);
        socket.ev.emit("messaging-history.set", { chats: [{ id: CHAT }], contacts: [], messages: [] });
    });
});

describe("messages WhatsApp held while the device was away", () => {
    const now = Math.floor(Date.now() / 1_000);
    const HOUR = 60 * 60;
    const hearing = async (sessionDir: string) => {
        const woken: string[] = [];
        const { socket } = await opened(sessionDir, ({ key }) => void woken.push(key.id ?? ""));
        socket.ev.emit("connection.update", { connection: "open" });
        return { socket, woken };
    };
    const held = (...messages: WaRawMessage[]) => ({ type: "append", messages });

    it("are handed on, once, however often a restart brings them again", async () => {
        const sessionDir = await sessionDirWith({ accountSyncCounter: 1 });
        const before = await hearing(sessionDir);
        before.socket.ev.emit("messages.upsert", { type: "notify", messages: [message("LIVE", now)] });
        before.socket.ev.emit("messages.upsert", held(message("AWAY", now - HOUR), message("LIVE", now)));
        before.socket.ev.emit("messages.upsert", held(message("AWAY", now - HOUR)));
        expect(before.woken).toEqual(["LIVE", "AWAY"]);
        closeWhatsAppConnection("wa-1");

        const after = await hearing(sessionDir);
        after.socket.ev.emit("messages.upsert", held(message("AWAY", now - HOUR), message("LATER", now)));
        expect(after.woken).toEqual(["LATER"]);
    });

    it("wake nothing when they are our own, older than a day, a channel's post, or history", async () => {
        const { socket, woken } = await hearing(await sessionDirWith({ accountSyncCounter: 1 }));
        const own = message("OWN", now);
        const post = message("POST", now);
        socket.ev.emit(
            "messages.upsert",
            held({ ...own, key: { ...own.key, fromMe: true } }, message("OLD", now - 25 * HOUR), { ...post, key: { ...post.key, remoteJid: "1203630@newsletter" } }),
        );
        socket.ev.emit("messaging-history.set", { chats: [], contacts: [], messages: [message("SYNCED", now)] });
        socket.ev.emit("messages.upsert", held(message("SYNCED", now)));
        expect(woken).toEqual([]);
    });

    it("wake nothing from before the device was linked, also after a restart", async () => {
        const sessionDir = await sessionDirWith({ accountSyncCounter: 0 });
        const paired = await hearing(sessionDir);
        paired.socket.ev.emit("connection.update", { isNewLogin: true });
        paired.socket.ev.emit("messages.upsert", held(message("BEFORE", now - HOUR), message("SINCE", now + HOUR)));
        expect(paired.woken).toEqual(["SINCE"]);
        closeWhatsAppConnection("wa-1");

        const after = await hearing(sessionDir);
        after.socket.ev.emit("messages.upsert", held(message("BEFORE TOO", now - HOUR), message("AWAY", now + 2 * HOUR)));
        expect(after.woken).toEqual(["AWAY"]);
    });
});

describe("a send", () => {
    // What a send that failed says of its message decides whether the daemon sends it again later.
    it("that met a closed connection never went, and one that failed any other way does not say so", async () => {
        const { connection, socket } = await opened(await sessionDirWith({ accountSyncCounter: 0 }));
        await expect(connection.sendText(CHAT, "too early")).rejects.toMatchObject({ failure: "unsent" });
        socket.ev.emit("connection.update", { connection: "open" });
        // How baileys refuses a write to a socket that closed under it.
        socket.sendMessage.mockRejectedValueOnce(Object.assign(new Error("Connection Closed"), { output: { statusCode: baileys.DisconnectReason.connectionClosed } }));
        await expect(connection.sendText(CHAT, "too late")).rejects.toMatchObject({ failure: "unsent" });
        socket.sendMessage.mockRejectedValueOnce(new Error("write failed"));
        await expect(connection.sendText(CHAT, "who knows")).rejects.toThrow(new Error("write failed"));
    });
});

describe("the address book of a session that synced before the store existed", () => {
    it("is read again from a snapshot, once", async () => {
        const sessionDir = await sessionDirWith({ accountSyncCounter: 3 });
        await writeFile(join(sessionDir, VERSION_FILE), JSON.stringify({ version: 7 }));
        const first = await opened(sessionDir);
        first.socket.resyncAppState.mockImplementation(async () => {
            // With no version on record WhatsApp sends the whole collection.
            expect((await first.socket.auth.keys.get("app-state-sync-version", [CONTACTS]))[CONTACTS]).toBeUndefined();
            first.socket.ev.emit("contacts.upsert", [{ id: CHAT, name: "Vicheta Samnang" }]);
            await first.socket.auth.keys.set({ "app-state-sync-version": { [CONTACTS]: { version: 9, hash: Buffer.alloc(0), indexValueMap: {} } } });
        });
        connectAndWait(first.socket);
        await waitFor(
            () => expect(first.log.info).toHaveBeenCalledWith({ capabilityId: "wa-1", before: 0, after: 1 }, "whatsapp contact book recovered"),
            SETTLES,
        );
        expect(first.socket.resyncAppState.mock.calls).toEqual([[[CONTACTS], false]]);
        expect(first.connection.nameOf(CHAT)).toBe("Vicheta Samnang");
        closeWhatsAppConnection("wa-1");

        const second = await opened(sessionDir);
        connectAndWait(second.socket);
        expect(second.socket.resyncAppState).not.toHaveBeenCalled();
    });

    it("keeps its old version when the snapshot is refused or does not land, and is asked for on the next connect", async () => {
        const sessionDir = await sessionDirWith({ accountSyncCounter: 3 });
        await writeFile(join(sessionDir, VERSION_FILE), JSON.stringify({ version: 7 }));
        const { log, socket } = await opened(sessionDir);
        const refused = new Error("item-not-found");
        socket.resyncAppState.mockRejectedValueOnce(refused);
        const said = "whatsapp contact book recovery did not complete; retrying on the next connect";
        connectAndWait(socket);
        await waitFor(() => expect(log.warn).toHaveBeenLastCalledWith({ err: refused, capabilityId: "wa-1" }, said), SETTLES);
        expect(JSON.parse(await readFile(join(sessionDir, VERSION_FILE), "utf8"))).toEqual({ version: 7 });

        connectAndWait(socket);
        await waitFor(() => expect(log.warn).toHaveBeenLastCalledWith({ err: undefined, capabilityId: "wa-1" }, said), SETTLES);
        expect(JSON.parse(await readFile(join(sessionDir, VERSION_FILE), "utf8"))).toEqual({ version: 7 });
        expect(socket.resyncAppState).toHaveBeenCalledTimes(2);
        expect(log.error).not.toHaveBeenCalled();
    });

    it("is not looked for on a connection closed before the wait was over", async () => {
        const { socket } = await opened(await sessionDirWith({ accountSyncCounter: 3 }));
        jest.useFakeTimers();
        socket.ev.emit("connection.update", { connection: "open" });
        // The card was removed or its number changed, and the store closed with it: a recovery that read it here failed
        // where nobody could catch it, which bun reports against this test.
        closeWhatsAppConnection("wa-1");
        jest.advanceTimersByTime(15_000);
        jest.useRealTimers();
        await new Promise((resolve) => setImmediate(resolve));
        expect(socket.resyncAppState).not.toHaveBeenCalled();
    });

    it("is left alone while the first sync has yet to run, once it has, and on a socket that has closed", async () => {
        const unsynced = await opened(await sessionDirWith({ accountSyncCounter: 0 }));
        connectAndWait(unsynced.socket);
        expect(unsynced.socket.resyncAppState).not.toHaveBeenCalled();
        // The sync that follows pairing brings the address book itself.
        unsynced.socket.ev.emit("creds.update", { accountSyncCounter: 1 });
        unsynced.socket.auth.creds.accountSyncCounter = 1;
        connectAndWait(unsynced.socket);
        expect(unsynced.socket.resyncAppState).not.toHaveBeenCalled();
        closeWhatsAppConnection("wa-1");

        const dropped = await opened(await sessionDirWith({ accountSyncCounter: 3 }));
        jest.useFakeTimers();
        dropped.socket.ev.emit("connection.update", { connection: "open" });
        dropped.socket.ev.emit("connection.update", { connection: "close" });
        jest.advanceTimersByTime(15_000);
        jest.useRealTimers();
        expect(dropped.socket.resyncAppState).not.toHaveBeenCalled();
    });
});
