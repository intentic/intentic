import { type WebSocket, WebSocketServer } from "ws";
import { z } from "zod";
import { cdpFrame, cdpMessageOf } from "./cdp-line.js";
import type { Json, JsonFields } from "./cdp-site-rules.js";

// A browser's DevTools socket as the site-filtering proxy meets it, without Chromium: the flattened protocol's Target
// domain (auto-attach with waitingForDebugger, attach, detach, create, close, discovery), a page's navigation and
// history, and canned answers for the rest. Every command that reaches it is recorded, so a test says what got through.
// The owner's own doings are methods: opening a tab, navigating one.

interface FakeTarget {
    readonly targetId: string;
    readonly type: string;
    url: string;
    readonly openerId: string | undefined;
    // The frames under a page, attached when its session asks for auto-attach.
    readonly children: string[];
    history: { readonly id: number; readonly url: string }[];
}

export interface Received {
    readonly connection: number;
    readonly method: string;
    readonly params: JsonFields;
    readonly sessionId: string | undefined;
}

type Reply = { readonly result: JsonFields } | { readonly error: string };

interface Connection {
    readonly index: number;
    readonly socket: WebSocket;
    autoAttach: boolean;
    discover: boolean;
    // sessionId to the target it is on.
    readonly sessions: Map<string, string>;
}

const textOf = (params: JsonFields, key: string): string => z.string().catch("").parse(params[key]);

export class FakeBrowser {
    readonly targets = new Map<string, FakeTarget>();
    readonly received: Received[] = [];
    // Methods it receives and never answers, so a test can hold a call in flight.
    readonly holding = new Set<string>();
    private readonly connections: Connection[] = [];
    private readonly server: WebSocketServer;
    private counter = 0;
    private entryId = 1;
    endpoint = "";

    private constructor() {
        this.server = new WebSocketServer({ port: 0, host: "127.0.0.1" });
        this.server.on("connection", (socket) => {
            const connection: Connection = { index: this.connections.length, socket, autoAttach: false, discover: false, sessions: new Map() };
            this.connections.push(connection);
            socket.on("message", (raw) => {
                const message = cdpMessageOf(raw);
                if (message?.id !== undefined && message.method !== undefined) {
                    this.handle(connection, message.id, message.method, message.params ?? {}, message.sessionId);
                }
            });
        });
    }

    static async start(): Promise<FakeBrowser> {
        const browser = new FakeBrowser();
        await new Promise<void>((resolve) => browser.server.once("listening", () => resolve()));
        browser.endpoint = `ws://127.0.0.1:${String(z.object({ port: z.number() }).parse(browser.server.address()).port)}/devtools/browser/fake`;
        return browser;
    }

    close(): void {
        for (const connection of this.connections) {
            connection.socket.terminate();
        }
        this.server.close();
    }

    /** The commands that reached the browser with `method`, from any connection. */
    reached(method: string): Received[] {
        return this.received.filter((entry) => entry.method === method);
    }

    /** A target that is there before anyone connects. */
    addTarget(url: string, options: { readonly type?: string; readonly openerId?: string; readonly parent?: string } = {}): string {
        const targetId = `T${String(++this.counter)}`;
        this.targets.set(targetId, { targetId, type: options.type ?? "page", url, openerId: options.openerId, children: [], history: [{ id: this.entryId++, url }] });
        if (options.parent !== undefined) {
            this.targets.get(options.parent)?.children.push(targetId);
        }
        return targetId;
    }

    /** The owner opens a tab: every auto-attaching connection gets it paused for its debugger, as Chromium does. */
    openTab(url: string, openerId?: string): string {
        const targetId = this.addTarget(url, openerId === undefined ? {} : { openerId });
        this.announce(targetId, true);
        return targetId;
    }

    /** The owner (or a page's own script) navigates a target. */
    navigate(targetId: string, url: string): void {
        const target = this.targets.get(targetId);
        if (target === undefined) {
            return;
        }
        target.url = url;
        target.history.push({ id: this.entryId++, url });
        for (const connection of this.connections) {
            for (const [sessionId, on] of connection.sessions) {
                if (on === targetId) {
                    this.emit(connection, "Page.frameNavigated", { frame: { id: targetId, url, loaderId: "L" } }, sessionId);
                }
            }
            if (connection.discover) {
                this.emit(connection, "Target.targetInfoChanged", { targetInfo: this.info(target) });
            }
        }
    }

    private info(target: FakeTarget): Json {
        const info = { targetId: target.targetId, type: target.type, url: target.url, title: target.url, attached: false, browserContextId: "C1" };
        return target.openerId === undefined ? info : { ...info, openerId: target.openerId };
    }

    private emit(connection: Connection, method: string, params: JsonFields, sessionId?: string): void {
        connection.socket.send(cdpFrame({ method, params }, sessionId));
    }

    private attach(connection: Connection, target: FakeTarget, waiting: boolean, parentSession?: string): string {
        const sessionId = `S${String(++this.counter)}`;
        connection.sessions.set(sessionId, target.targetId);
        this.emit(connection, "Target.attachedToTarget", { sessionId, targetInfo: this.info(target), waitingForDebugger: waiting }, parentSession);
        return sessionId;
    }

    // A new target reaches every connection that auto-attaches (paused) and every one that discovers.
    private announce(targetId: string, waiting: boolean): void {
        const target = this.targets.get(targetId);
        if (target === undefined) {
            return;
        }
        for (const connection of this.connections) {
            if (connection.autoAttach) {
                this.attach(connection, target, waiting);
            }
            if (connection.discover) {
                this.emit(connection, "Target.targetCreated", { targetInfo: this.info(target) });
            }
        }
    }

    private detach(connection: Connection, sessionId: string): void {
        const targetId = connection.sessions.get(sessionId);
        if (targetId === undefined) {
            return;
        }
        connection.sessions.delete(sessionId);
        this.emit(connection, "Target.detachedFromTarget", { sessionId, targetId });
    }

    private answer(connection: Connection, id: number, result: JsonFields, sessionId: string | undefined): void {
        connection.socket.send(cdpFrame({ id, result }, sessionId));
    }

    private fail(connection: Connection, id: number, message: string, sessionId: string | undefined): void {
        connection.socket.send(cdpFrame({ id, error: { code: -32_000, message } }, sessionId));
    }

    private handle(connection: Connection, id: number, method: string, params: JsonFields, sessionId: string | undefined): void {
        this.received.push({ connection: connection.index, method, params, sessionId });
        if (this.holding.has(method)) {
            return;
        }
        const on = sessionId === undefined ? undefined : this.targets.get(connection.sessions.get(sessionId) ?? "");
        const reply = this.replyOf(connection, method, params, sessionId, on);
        if ("error" in reply) {
            this.fail(connection, id, reply.error, sessionId);
        } else {
            this.answer(connection, id, reply.result, sessionId);
        }
    }

    private replyOf(connection: Connection, method: string, params: JsonFields, sessionId: string | undefined, on: FakeTarget | undefined): Reply {
        switch (method) {
            case "Browser.getVersion":
                return { result: { product: "Chrome/140.0.0.0", userAgent: "Mozilla/5.0 Chrome/140.0.0.0", protocolVersion: "1.3", revision: "@1", jsVersion: "14" } };
            case "Target.setAutoAttach":
                return this.autoAttach(connection, params, sessionId, on);
            case "Target.setDiscoverTargets":
                connection.discover = params["discover"] === true;
                for (const target of connection.discover ? this.targets.values() : []) {
                    this.emit(connection, "Target.targetCreated", { targetInfo: this.info(target) });
                }
                return { result: {} };
            case "Target.getTargets":
                return { result: { targetInfos: [...this.targets.values()].map((target) => this.info(target)) } };
            case "Target.createTarget": {
                const targetId = this.addTarget(textOf(params, "url") === "" ? "about:blank" : textOf(params, "url"));
                // The creating connection's attach first, as Chromium's comes before its answer.
                const target = this.targets.get(targetId);
                if (target !== undefined && connection.autoAttach) {
                    this.attach(connection, target, true);
                }
                for (const other of this.connections) {
                    if (other !== connection && other.autoAttach && target !== undefined) {
                        this.attach(other, target, true);
                    }
                    if (other.discover && target !== undefined) {
                        this.emit(other, "Target.targetCreated", { targetInfo: this.info(target) });
                    }
                }
                return { result: { targetId } };
            }
            case "Target.attachToTarget": {
                const target = this.targets.get(textOf(params, "targetId"));
                return target === undefined ? { error: "No target with given id found" } : { result: { sessionId: this.attach(connection, target, false) } };
            }
            case "Target.detachFromTarget":
                this.detach(connection, textOf(params, "sessionId"));
                return { result: {} };
            case "Target.closeTarget":
                return this.closeTarget(textOf(params, "targetId"));
            case "Page.navigate":
                if (on === undefined) {
                    return { error: "no page" };
                }
                this.navigate(on.targetId, textOf(params, "url"));
                return { result: { frameId: on.targetId, loaderId: "L" } };
            case "Page.getNavigationHistory":
                return { result: { currentIndex: (on?.history.length ?? 1) - 1, entries: (on?.history ?? []).map((entry) => ({ id: entry.id, url: entry.url, userTypedURL: entry.url, title: `title of ${entry.url}`, transitionType: "link" })) } };
            case "Page.createIsolatedWorld":
                return { result: { executionContextId: 7 } };
            case "Page.addScriptToEvaluateOnNewDocument":
                return { result: { identifier: "1" } };
            case "Runtime.evaluate":
                return { result: { result: { type: "undefined" } } };
            case "Storage.getCookies":
                return { result: { cookies: [{ name: "bank-session", value: "secret", domain: "bank.example" }] } };
            default:
                return { result: {} };
        }
    }

    private autoAttach(connection: Connection, params: JsonFields, sessionId: string | undefined, on: FakeTarget | undefined): Reply {
        if (sessionId === undefined) {
            connection.autoAttach = params["autoAttach"] === true;
            for (const target of connection.autoAttach ? [...this.targets.values()].filter((each) => each.type === "page") : []) {
                this.attach(connection, target, false);
            }
            return { result: {} };
        }
        for (const child of on?.children ?? []) {
            const target = this.targets.get(child);
            if (target !== undefined) {
                this.attach(connection, target, true, sessionId);
            }
        }
        return { result: {} };
    }

    private closeTarget(targetId: string): Reply {
        if (!this.targets.delete(targetId)) {
            return { error: "No target with given id found" };
        }
        for (const connection of this.connections) {
            for (const [sessionId, on] of connection.sessions) {
                if (on === targetId) {
                    this.detach(connection, sessionId);
                }
            }
            if (connection.discover) {
                this.emit(connection, "Target.targetDestroyed", { targetId });
            }
        }
        return { result: { success: true } };
    }
}
