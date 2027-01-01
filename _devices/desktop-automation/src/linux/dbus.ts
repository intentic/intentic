import { existsSync } from "node:fs";
import { connect, type Socket } from "node:net";
import { DBusError, type DBusValue, decodeMessage, encodeMessage, isText, type Message, MessageType, NO_REPLY_EXPECTED } from "./dbus-wire.js";

/* A SESSION D-BUS CLIENT IN PLAIN TYPESCRIPT (2026-12-04), for the one thing on Linux that answers only over D-Bus and
   only for as long as the caller stays connected: the xdg-desktop-portal Remote Desktop session (portal.ts) that types
   and moves the pointer on GNOME and KDE under Wayland. A `gdbus call` per action would end the session with its own
   connection, and a native addon cannot ride in the single-file compiled agent, so this speaks the wire protocol
   itself (dbus-wire.ts): SASL EXTERNAL, then messages marshalled by their signatures. It carries method calls, their
   replies and errors, and signals; no unix fds, no exported objects, no introspection. */

export { type DBusValue, Variant } from "./dbus-wire.js";

/* Where the session bus listens. DBUS_SESSION_BUS_ADDRESS names it (`unix:path=…` on every current distribution,
   `unix:abstract=…` on older ones); a process started without it (a systemd user service before the desktop came up)
   finds the bus systemd puts in its runtime directory. */
export const sessionBusPath = (env: NodeJS.ProcessEnv): string | undefined => {
    for (const address of (env["DBUS_SESSION_BUS_ADDRESS"] ?? "").split(";")) {
        const colon = address.indexOf(":");
        if (address.slice(0, colon) !== "unix") {
            continue;
        }
        const keys = new Map(
            address
                .slice(colon + 1)
                .split(",")
                .map((pair) => [pair.slice(0, pair.indexOf("=")), unescapeAddress(pair.slice(pair.indexOf("=") + 1))] as const),
        );
        const path = keys.get("path") ?? "";
        const abstract = keys.get("abstract") ?? "";
        if (path !== "" || abstract !== "") {
            return path === "" ? `\0${abstract}` : path;
        }
    }
    const runtime = env["XDG_RUNTIME_DIR"] ?? (process.getuid === undefined ? undefined : `/run/user/${process.getuid()}`);
    const fallback = runtime === undefined ? undefined : `${runtime}/bus`;
    return fallback !== undefined && existsSync(fallback) ? fallback : undefined;
};

// D-Bus escapes an address value byte by byte as %XX.
const unescapeAddress = (value: string): string => {
    try {
        return decodeURIComponent(value);
    } catch {
        return value;
    }
};

// The uid EXTERNAL authentication offers, hex-encoded as its ASCII digits.
const externalAuthLine = (uid: number): string => `AUTH EXTERNAL ${Buffer.from(String(uid), "ascii").toString("hex")}\r\n`;

const CALL_TIMEOUT_MS = 10_000;
const CONNECT_TIMEOUT_MS = 5_000;

export interface MethodCall {
    readonly destination: string;
    readonly path: string;
    readonly interface: string;
    readonly member: string;
    readonly signature?: string;
    readonly body?: readonly DBusValue[];
    readonly timeoutMs?: number;
}

export interface SignalMatch {
    readonly path?: string;
    readonly interface?: string;
    readonly member?: string;
}

type SignalHandler = (body: readonly DBusValue[], message: Message) => void;

interface Pending {
    readonly resolve: (body: readonly DBusValue[]) => void;
    readonly reject: (error: Error) => void;
    readonly timer: ReturnType<typeof setTimeout>;
}

const disconnected = (why: string): DBusError => new DBusError("org.freedesktop.DBus.Error.Disconnected", why);

const BUS = { destination: "org.freedesktop.DBus", path: "/org/freedesktop/DBus", interface: "org.freedesktop.DBus" } as const;

// Authenticates on a fresh socket: EXTERNAL with this process's uid, which is what a session bus accepts. Answers
// whatever arrived after the bus's OK, which is nothing on any bus that waits for BEGIN, as the protocol says it must.
const authenticate = (socket: Socket): Promise<Buffer> =>
    new Promise((resolve, reject) => {
        let said = Buffer.alloc(0);
        const onData = (chunk: Buffer): void => {
            said = Buffer.concat([said, chunk]);
            const end = said.indexOf("\r\n");
            if (end < 0) {
                return;
            }
            const line = said.toString("ascii", 0, end);
            said = said.subarray(end + 2);
            if (line.startsWith("DATA")) {
                socket.write("DATA\r\n");
                return;
            }
            socket.off("data", onData);
            if (line.startsWith("OK")) {
                socket.write("BEGIN\r\n");
                resolve(said);
                return;
            }
            reject(new DBusError("org.freedesktop.DBus.Error.AuthFailed", `The session bus refused this process: ${line}`));
        };
        socket.on("data", onData);
        socket.write(Buffer.concat([Buffer.from([0]), Buffer.from(externalAuthLine(process.getuid?.() ?? 0), "ascii")]));
    });

const reach = (path: string): Promise<Socket> =>
    new Promise((resolve, reject) => {
        const opened = connect({ path });
        const timer = setTimeout(() => {
            opened.destroy();
            reject(new DBusError("org.freedesktop.DBus.Error.Timeout", `The session bus at ${path} did not answer.`));
        }, CONNECT_TIMEOUT_MS);
        opened.once("connect", () => {
            clearTimeout(timer);
            resolve(opened);
        });
        opened.once("error", (error) => {
            clearTimeout(timer);
            reject(new DBusError("org.freedesktop.DBus.Error.NoServer", `Could not reach the session bus at ${path}: ${error.message}`));
        });
    });

const fits = (match: SignalMatch, message: Message): boolean =>
    (match.path === undefined || match.path === message.path) &&
    (match.interface === undefined || match.interface === message.interface) &&
    (match.member === undefined || match.member === message.member);

/* One connection to a bus, held open: everything the portal hands this process (a session, its devices) lasts exactly as
   long as this socket. Replies are matched to calls by serial; signals go to every handler whose match fits, and only
   arrive at all for the rules added with `addMatch`. */
export class DBusConnection {
    readonly #socket: Socket;
    #serial = 0;
    #inbox: Buffer = Buffer.alloc(0);
    #closed: Error | undefined;
    readonly #pending = new Map<number, Pending>();
    readonly #signals = new Set<{ readonly match: SignalMatch; readonly handler: SignalHandler }>();
    readonly #onClose = new Set<(why: Error) => void>();
    #uniqueName = "";
    readonly #ended: Promise<Error>;
    #end: (why: Error) => void = () => undefined;
    #active = 0;

    private constructor(socket: Socket) {
        this.#socket = socket;
        // Idle connections never keep Node/Bun alive; active calls and signal subscriptions ref the socket.
        socket.unref();
        this.#ended = new Promise((resolve) => {
            this.#end = resolve;
        });
    }

    #hold(): void {
        this.#active += 1;
        if (this.#active === 1 && this.#closed === undefined) {
            this.#socket.ref();
        }
    }

    #release(): void {
        this.#active = Math.max(0, this.#active - 1);
        if (this.#active === 0 && this.#closed === undefined) {
            this.#socket.unref();
        }
    }

    // Connects, authenticates and says Hello, which every bus wants first and which answers this connection's own name.
    static async open(path: string): Promise<DBusConnection> {
        const socket = await reach(path);
        try {
            const early = await authenticate(socket);
            const connection = new DBusConnection(socket);
            connection.#listen(early);
            const [name] = await connection.call({ ...BUS, member: "Hello" });
            connection.#uniqueName = isText(name) ? name : "";
            return connection;
        } catch (error) {
            socket.destroy();
            throw error;
        }
    }

    // This connection's name on the bus (":1.234"), which the portal builds its request and session paths from.
    get uniqueName(): string {
        return this.#uniqueName;
    }

    get closed(): boolean {
        return this.#closed !== undefined;
    }

    // Settles with the reason once the connection is gone, for a wait that should end with it.
    get ended(): Promise<Error> {
        return this.#ended;
    }

    #listen(early: Buffer): void {
        this.#socket.on("data", (chunk: Buffer) => this.#receive(chunk));
        this.#socket.on("error", (error) => this.#shut(disconnected(error.message)));
        this.#socket.on("close", () => this.#shut(disconnected("The session bus connection closed.")));
        if (early.length > 0) {
            this.#receive(early);
        }
    }

    #receive(chunk: Buffer): void {
        this.#inbox = this.#inbox.length === 0 ? chunk : Buffer.concat([this.#inbox, chunk]);
        for (;;) {
            let decoded: ReturnType<typeof decodeMessage>;
            try {
                decoded = decodeMessage(this.#inbox);
            } catch (error) {
                this.#shut(error instanceof Error ? error : new Error(String(error)));
                this.#socket.destroy();
                return;
            }
            if (decoded === undefined) {
                return;
            }
            this.#inbox = this.#inbox.subarray(decoded.length);
            this.#dispatch(decoded.message);
        }
    }

    #dispatch(message: Message): void {
        if (message.type === MessageType.signal) {
            for (const { match, handler } of this.#signals) {
                if (fits(match, message)) {
                    handler(message.body, message);
                }
            }
            return;
        }
        const serial = message.replySerial ?? -1;
        const pending = this.#pending.get(serial);
        if (pending === undefined || (message.type !== MessageType.reply && message.type !== MessageType.error)) {
            return;
        }
        this.#pending.delete(serial);
        clearTimeout(pending.timer);
        this.#release();
        if (message.type === MessageType.reply) {
            pending.resolve(message.body);
            return;
        }
        const [said] = message.body;
        const name = message.errorName ?? "org.freedesktop.DBus.Error.Failed";
        pending.reject(new DBusError(name, isText(said) ? said : name));
    }

    #shut(why: Error): void {
        if (this.#closed !== undefined) {
            return;
        }
        this.#closed = why;
        for (const pending of this.#pending.values()) {
            clearTimeout(pending.timer);
            pending.reject(why);
        }
        this.#pending.clear();
        this.#end(why);
        for (const handler of this.#onClose) {
            handler(why);
        }
    }

    #send(call: MethodCall, flags: number): number {
        if (this.#closed !== undefined) {
            throw this.#closed;
        }
        this.#serial = (this.#serial % 0xffff_fffe) + 1;
        const { destination, path, member } = call;
        const message: Message = {
            type: MessageType.call,
            flags,
            serial: this.#serial,
            destination,
            path,
            interface: call.interface,
            member,
            signature: call.signature ?? "",
            body: call.body ?? [],
        };
        this.#socket.write(encodeMessage(message));
        return this.#serial;
    }

    // Calls a method and answers its reply's body; a D-Bus error reply rejects as a DBusError.
    call(call: MethodCall): Promise<readonly DBusValue[]> {
        return new Promise((resolve, reject) => {
            let serial: number;
            try {
                serial = this.#send(call, 0);
            } catch (error) {
                reject(error instanceof Error ? error : new Error(String(error)));
                return;
            }
            const timer = setTimeout(() => {
                if (this.#pending.delete(serial)) {
                    this.#release();
                }
                reject(new DBusError("org.freedesktop.DBus.Error.NoReply", `${call.interface}.${call.member} did not answer.`));
            }, call.timeoutMs ?? CALL_TIMEOUT_MS);
            this.#hold();
            this.#pending.set(serial, { resolve, reject, timer });
        });
    }

    // Sends a call whose reply nobody waits for.
    notify(call: MethodCall): void {
        this.#send(call, NO_REPLY_EXPECTED);
    }

    // Asks the bus to deliver the signals `match` describes, and hands each to `handler`. Answers how to stop.
    async subscribe(match: SignalMatch, handler: SignalHandler): Promise<() => void> {
        const entry = { match, handler };
        this.#signals.add(entry);
        this.#hold();
        const rule = signalRule(match);
        try {
            await this.call({ ...BUS, member: "AddMatch", signature: "s", body: [rule] });
        } catch (error) {
            this.#signals.delete(entry);
            this.#release();
            throw error;
        }
        let stopped = false;
        return () => {
            if (stopped) {
                return;
            }
            stopped = true;
            this.#signals.delete(entry);
            this.#release();
            if (this.#closed === undefined) {
                this.notify({ ...BUS, member: "RemoveMatch", signature: "s", body: [rule] });
            }
        };
    }

    onClose(handler: (why: Error) => void): void {
        this.#onClose.add(handler);
    }

    close(): void {
        this.#socket.destroy();
        this.#shut(disconnected("Closed by this process."));
    }
}

// A match rule for one signal, in D-Bus match-rule syntax.
const signalRule = (match: SignalMatch): string =>
    [
        "type='signal'",
        ...(match.interface === undefined ? [] : [`interface='${match.interface}'`]),
        ...(match.member === undefined ? [] : [`member='${match.member}'`]),
        ...(match.path === undefined ? [] : [`path='${match.path}'`]),
    ].join(",");

// Opens a connection to the session bus `env` names.
export const openSessionBus = async (env: NodeJS.ProcessEnv): Promise<DBusConnection> => {
    const path = sessionBusPath(env);
    if (path === undefined) {
        throw new DBusError("org.freedesktop.DBus.Error.NoServer", "This process has no session bus (no DBUS_SESSION_BUS_ADDRESS, and none in its runtime directory).");
    }
    return await DBusConnection.open(path);
};
