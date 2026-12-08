import { type RawData, WebSocket } from "ws";
import { z } from "zod";
import { CDP_MAX_PAYLOAD, type CdpMessage, cdpFrame, cdpMessageOf } from "./cdp-line.js";
import { type Json, type JsonFields, standingOf } from "./cdp-site-rules.js";
import type { ProxyState } from "./site-filter-proxy.js";
import { NO_TARGET, type Session, type TargetInfo, TargetInfoSchema, type VerdictHost, verdictOf } from "./site-filter-verdicts.js";

// One client of the site-filtering proxy (site-filter-proxy.ts), an agent's @playwright/mcp backend, relayed to a socket
// of its own on the owner's browser. Playwright speaks the flattened protocol: one browser-level socket, auto-attach with
// every page, frame and worker answering under a sessionId of its own. So what passes is decided per session:
//
// - A target the browser attaches is shown to the client only when it is a page on an allowed site, a blank page the
//   agent opened itself (or one a shown page opened), or a frame or worker of a shown page that is not on a refused
//   site. Any other is let run on as if nobody had attached (a new tab waits for its debugger otherwise) and let go of.
// - A shown page that leaves for a refused site (its own Page.frameNavigated or Page.frameRequestedNavigation, or the
//   control line's Target.targetInfoChanged) is taken away: let go of upstream, and the client told
//   Target.detachedFromTarget, as if it had closed; whatever it still waited for on it is answered with the refusal.
// - A page that arrives on an allowed site later (the owner opened it, or allowed its site) is attached on the client's
//   socket, so it reaches the client as auto-attach would have brought it.
// - Each command is judged by site-filter-verdicts.ts; every client id is renumbered, so the proxy's own commands on the
//   socket never collide with the client's.

export interface ClientDeps {
    readonly state: ProxyState;
    readonly upstream: string;
    readonly gone: (link: ClientLink) => void;
}

export interface ClientLink {
    // The control line saw a target appear (`created`) or change; `raw` is its targetInfo as the browser said it.
    readonly targetChanged: (info: TargetInfo, raw: Json, created: boolean) => void;
    readonly targetDestroyed: (targetId: string) => void;
    // The owner's choice changed.
    readonly recheck: () => void;
    readonly close: () => void;
}

// What an agent may hold: pages and what runs in them. Extension pages, the browser's own UI and whatever else Chromium
// lists stay hidden whatever their URL.
const HELD_TYPES = new Set(["page", "iframe", "worker", "shared_worker", "service_worker"]);

// Chromium's own word for a session it does not have, so a hidden one reads as absent.
const NO_SESSION = "Session with given id not found.";
const SERVER_ERROR = -32_000;
const SESSION_ERROR = -32_001;

type Pending =
    | {
          readonly kind: "client";
          readonly clientId: number;
          readonly sessionId: string | undefined;
          readonly after: ((result: JsonFields) => JsonFields) | undefined;
          readonly failed: (() => void) | undefined;
      }
    | { readonly kind: "own" };

const AttachedSchema = z.looseObject({ sessionId: z.string(), targetInfo: TargetInfoSchema, waitingForDebugger: z.boolean().optional() });
const DetachedSchema = z.looseObject({ sessionId: z.string() });
const NavigatedSchema = z.looseObject({ frame: z.looseObject({ id: z.string(), url: z.string() }) });
const FrameUrlSchema = z.looseObject({ frameId: z.string(), url: z.string() });

const send = (socket: WebSocket, frame: string): void => {
    if (socket.readyState === WebSocket.OPEN) {
        socket.send(frame);
    }
};

class Relay implements ClientLink, VerdictHost {
    private readonly upstream: WebSocket;
    private readonly sessions = new Map<string, Session>();
    private readonly pending = new Map<number, Pending>();
    // Why a session was taken away, for whatever the client still sends on it.
    private readonly cutReasons = new Map<string, string>();
    // Messages the client sent before the browser's socket opened.
    private readonly early: string[] = [];
    // Targets being attached on the client's behalf, so a burst of changes attaches each once.
    private readonly attaching = new Set<string>();
    // The pages a Target.createTarget's attach claimed before its answer came.
    private readonly claimed = new Set<string>();
    private creating = 0;
    private autoAttach = false;
    private discover = false;
    private nextId = 1;
    private closed = false;

    constructor(
        private readonly client: WebSocket,
        private readonly deps: ClientDeps,
    ) {
        this.upstream = new WebSocket(deps.upstream, { maxPayload: CDP_MAX_PAYLOAD, perMessageDeflate: false });
        this.upstream.on("open", () => {
            for (const frame of this.early.splice(0)) {
                send(this.upstream, frame);
            }
        });
        this.upstream.on("message", (raw: RawData) => this.fromUpstream(raw));
        this.upstream.on("close", () => this.close());
        // allow(silent-catch): an error is followed by the socket's close, which ends the link.
        this.upstream.on("error", () => undefined);
        client.on("message", (raw: RawData) => this.fromClient(raw));
        client.on("close", () => this.close());
        // allow(silent-catch): as above, for the client's socket.
        client.on("error", () => undefined);
    }

    private get state(): ProxyState {
        return this.deps.state;
    }

    /* ---- what verdicts read (VerdictHost) ---- */

    readonly sites = (): readonly string[] => this.state.options.policy().sites;
    readonly paused = (): boolean => this.state.options.policy().paused;
    readonly refusal = (host: string | undefined): string => this.state.options.refusal(host);
    readonly sessionShown = (sessionId: string): boolean => this.sessions.get(sessionId)?.shown === true;
    readonly autoAttaching = (on: boolean): void => {
        this.autoAttach = on;
    };
    readonly discovering = (on: boolean): void => {
        this.discover = on;
    };
    readonly createSent = (): void => {
        this.creating += 1;
    };
    readonly createFailed = (): void => {
        this.creating = Math.max(0, this.creating - 1);
    };

    // The page a Target.createTarget answered with is the agent's own; one its attach did not claim (it came with a URL
    // nothing could match it by) is offered now, so the client gets it.
    readonly created = (targetId: string | undefined): void => {
        if (targetId === undefined || this.claimed.delete(targetId)) {
            return;
        }
        this.createFailed();
        this.state.agentPages.add(targetId);
        const known = this.state.targets.get(targetId);
        if (known !== undefined) {
            this.offer(known.info);
        }
    };

    readonly targetShown = (targetId: string): boolean => {
        if ([...this.sessions.values()].some((session) => session.shown && session.targetId === targetId)) {
            return true;
        }
        const info = this.state.targets.get(targetId)?.info;
        if (info === undefined || this.paused() || !HELD_TYPES.has(info.type)) {
            return false;
        }
        const standing = standingOf(info.url, this.sites());
        return standing.kind === "allowed" || (standing.kind === "neutral" && this.state.agentPages.has(targetId));
    };

    readonly refusedTarget = (targetId: string | undefined): string => {
        if (this.paused()) {
            return this.refusal(undefined);
        }
        const url = targetId === undefined ? undefined : this.state.targets.get(targetId)?.info.url;
        const standing = url === undefined ? undefined : standingOf(url, this.sites());
        return standing?.kind === "refused" ? this.refusal(standing.host) : NO_TARGET;
    };

    readonly announceTargets = (): void => {
        for (const known of this.state.targets.values()) {
            if (this.targetShown(known.info.targetId)) {
                this.toClient({ method: "Target.targetCreated", params: { targetInfo: known.raw } }, undefined);
            }
        }
    };

    /* ---- what the proxy tells it (ClientLink) ---- */

    readonly targetChanged = (info: TargetInfo, raw: Json, created: boolean): void => {
        if (!created) {
            for (const session of this.sessions.values()) {
                if (session.shown && session.targetId === info.targetId) {
                    this.moved(session, info.url);
                }
            }
            this.offer(info);
        }
        if (this.discover && this.targetShown(info.targetId)) {
            this.toClient({ method: created ? "Target.targetCreated" : "Target.targetInfoChanged", params: { targetInfo: raw } }, undefined);
        }
    };

    readonly targetDestroyed = (targetId: string): void => {
        if (this.discover && this.targetShown(targetId)) {
            this.toClient({ method: "Target.targetDestroyed", params: { targetId } }, undefined);
        }
    };

    readonly recheck = (): void => {
        for (const session of this.sessions.values()) {
            if (session.shown) {
                this.moved(session, session.url);
            }
        }
        for (const known of this.state.targets.values()) {
            this.offer(known.info);
        }
    };

    readonly close = (): void => {
        if (this.closed) {
            return;
        }
        this.closed = true;
        for (const session of this.sessions.values()) {
            if (session.shown && isTopPage(session)) {
                this.state.marker.hide(session.targetId);
            }
        }
        this.sessions.clear();
        this.client.close();
        this.upstream.close();
        this.deps.gone(this);
    };

    /* ---- the two sockets ---- */

    private toUpstream(frame: string): void {
        if (this.upstream.readyState === WebSocket.CONNECTING) {
            this.early.push(frame);
            return;
        }
        send(this.upstream, frame);
    }

    // A command of the proxy's own on the client's socket; its answer goes nowhere.
    private own(method: string, params: JsonFields, sessionId?: string): void {
        const id = this.nextId++;
        this.pending.set(id, { kind: "own" });
        this.toUpstream(cdpFrame({ id, method, params }, sessionId));
    }

    private toClient(fields: JsonFields, sessionId: string | undefined): void {
        send(this.client, cdpFrame(fields, sessionId));
    }

    private errorToClient(id: number, message: string, sessionId: string | undefined, code = SERVER_ERROR): void {
        this.toClient({ id, error: { code, message } }, sessionId);
    }

    private fromClient(raw: RawData): void {
        const message = cdpMessageOf(raw);
        if (message?.id === undefined || message.method === undefined) {
            return;
        }
        const { id, method, sessionId } = message;
        const session = sessionId === undefined ? undefined : this.sessions.get(sessionId);
        if (sessionId !== undefined && session?.shown !== true) {
            const reason = this.cutReasons.get(sessionId);
            this.errorToClient(id, reason ?? NO_SESSION, sessionId, reason === undefined ? SESSION_ERROR : SERVER_ERROR);
            return;
        }
        const verdict = verdictOf(this, method, message.params ?? {}, session);
        if (verdict.kind === "refuse") {
            this.errorToClient(id, verdict.message, sessionId);
            return;
        }
        if (verdict.kind === "answer") {
            this.toClient({ id, result: verdict.result }, sessionId);
            verdict.afterwards?.();
            return;
        }
        const upstreamId = this.nextId++;
        this.pending.set(upstreamId, { kind: "client", clientId: id, sessionId, after: verdict.after, failed: verdict.failed });
        this.toUpstream(cdpFrame({ id: upstreamId, method, params: verdict.params }, sessionId));
    }

    private fromUpstream(raw: RawData): void {
        const text = raw.toString();
        const message = cdpMessageOf(text);
        if (message?.id !== undefined) {
            this.answered(message, message.id);
        } else if (message?.method !== undefined) {
            this.event(text, message, message.method);
        }
    }

    private answered(message: CdpMessage, id: number): void {
        const call = this.pending.get(id);
        this.pending.delete(id);
        if (call?.kind !== "client" || (call.sessionId !== undefined && !this.sessionShown(call.sessionId))) {
            return;
        }
        if (message.error !== undefined) {
            call.failed?.();
            this.toClient({ id: call.clientId, error: message.error }, message.sessionId);
            return;
        }
        const result = message.result ?? {};
        this.toClient({ id: call.clientId, result: call.after === undefined ? result : call.after(result) }, message.sessionId);
    }

    private event(raw: string, message: CdpMessage, method: string): void {
        const params = message.params ?? {};
        const session = message.sessionId === undefined ? undefined : this.sessions.get(message.sessionId);
        if (message.sessionId !== undefined && session?.shown !== true) {
            return;
        }
        if (method === "Target.attachedToTarget") {
            this.attached(message.sessionId, raw, params);
        } else if (method === "Target.detachedFromTarget") {
            this.detached(raw, params);
        } else if (method.startsWith("Target.") || method.startsWith("Browser.download")) {
            // Discovery reaches the client from the control line (targetChanged), filtered; downloads are the owner's.
        } else if (session === undefined || !this.navigationCut(session, method, params)) {
            send(this.client, raw);
        }
    }

    /* ---- sessions ---- */

    // Whether a target the browser just attached is the client's to see; `parent` is the shown session it came through.
    private shownOnAttach(info: TargetInfo, parent: Session | undefined): boolean {
        if (this.paused() || !HELD_TYPES.has(info.type)) {
            return false;
        }
        const standing = standingOf(info.url, this.sites());
        if (standing.kind === "allowed") {
            this.claimCreated(info, parent);
            return true;
        }
        if (standing.kind === "refused") {
            return false;
        }
        if (parent !== undefined) {
            return parent.shown;
        }
        return info.type === "page" && (this.state.agentPages.has(info.targetId) || (info.openerId !== undefined && this.shownPage(info.openerId)) || this.claimCreated(info, parent));
    }

    // A page with no opener attached while the client's Target.createTarget is in flight is the page it asked for.
    private claimCreated(info: TargetInfo, parent: Session | undefined): boolean {
        if (this.creating === 0 || parent !== undefined || info.type !== "page" || info.openerId !== undefined) {
            return false;
        }
        this.creating -= 1;
        this.claimed.add(info.targetId);
        this.state.agentPages.add(info.targetId);
        return true;
    }

    private shownPage(targetId: string): boolean {
        return [...this.sessions.values()].some((session) => session.shown && isTopPage(session) && session.targetId === targetId);
    }

    private attached(parentId: string | undefined, raw: string, params: JsonFields): void {
        const event = AttachedSchema.safeParse(params).data;
        if (event === undefined) {
            return;
        }
        const info = event.targetInfo;
        const shown = this.shownOnAttach(info, parentId === undefined ? undefined : this.sessions.get(parentId));
        const session: Session = { id: event.sessionId, targetId: info.targetId, type: info.type, parent: parentId, url: info.url, shown, history: new Map() };
        this.sessions.set(session.id, session);
        if (shown) {
            send(this.client, raw);
            if (isTopPage(session)) {
                this.state.marker.show(info.targetId);
            }
            return;
        }
        // Hidden: let it run on as if nobody had attached, then let go of it.
        if (event.waitingForDebugger === true) {
            this.own("Runtime.runIfWaitingForDebugger", {}, session.id);
        }
        this.own("Target.detachFromTarget", { sessionId: session.id }, parentId);
    }

    private detached(raw: string, params: JsonFields): void {
        const sessionId = DetachedSchema.safeParse(params).data?.sessionId;
        const session = sessionId === undefined ? undefined : this.sessions.get(sessionId);
        if (session === undefined) {
            return;
        }
        // A cut session's reason outlives it: the client may still send on it after the browser let it go.
        for (const each of [session, ...this.descendants(session)]) {
            this.sessions.delete(each.id);
        }
        if (session.shown) {
            send(this.client, raw);
            if (isTopPage(session)) {
                this.state.marker.hide(session.targetId);
            }
        }
    }

    private descendants(root: Session): Session[] {
        const children = [...this.sessions.values()].filter((session) => session.parent === root.id);
        return children.flatMap((child) => [child, ...this.descendants(child)]);
    }

    // An event on a shown session that says its own frame is going elsewhere; true when it was taken away for it.
    private navigationCut(session: Session, method: string, params: JsonFields): boolean {
        if (method === "Page.frameNavigated") {
            const frame = NavigatedSchema.safeParse(params).data?.frame;
            if (frame?.id === session.targetId) {
                this.moved(session, frame.url);
            }
        } else if (method === "Page.frameRequestedNavigation" || method === "Page.navigatedWithinDocument") {
            const request = FrameUrlSchema.safeParse(params).data;
            if (request?.frameId === session.targetId) {
                this.moved(session, request.url);
            }
        }
        return !session.shown;
    }

    // A shown session's URL moved: kept while it stays on an allowed site or blank, taken away otherwise.
    private moved(session: Session, url: string): void {
        if (this.paused()) {
            this.cut(session, undefined);
            return;
        }
        const standing = standingOf(url, this.sites());
        if (standing.kind === "refused") {
            this.cut(session, standing.host);
            return;
        }
        session.url = url;
    }

    // A shown session taken away from the client: let go of upstream, its waiting calls refused, the client told it
    // detached. The owner's page itself is untouched.
    private cut(session: Session, host: string | undefined): void {
        if (!session.shown) {
            return;
        }
        const reason = this.refusal(host);
        const gone = new Set([session, ...this.descendants(session)].map((each) => each.id));
        for (const id of gone) {
            const each = this.sessions.get(id);
            if (each !== undefined) {
                each.shown = false;
            }
            this.cutReasons.set(id, reason);
        }
        for (const [id, call] of this.pending) {
            if (call.kind === "client" && call.sessionId !== undefined && gone.has(call.sessionId)) {
                this.pending.delete(id);
                this.errorToClient(call.clientId, reason, call.sessionId);
            }
        }
        this.own("Target.detachFromTarget", { sessionId: session.id }, session.parent);
        this.toClient({ method: "Target.detachedFromTarget", params: { sessionId: session.id, targetId: session.targetId } }, session.parent);
        if (isTopPage(session)) {
            this.pageTaken(session, host);
        }
    }

    private pageTaken(session: Session, host: string | undefined): void {
        this.state.marker.hide(session.targetId);
        if (this.discover) {
            this.toClient({ method: "Target.targetDestroyed", params: { targetId: session.targetId } }, undefined);
        }
        this.state.notes.push(
            host === undefined
                ? `The owner's browser took its pages out of your reach. ${this.refusal(undefined)}`
                : `A page you held in the owner's browser went to ${host}, so it was taken out of your reach. ${this.refusal(host)}`,
        );
    }

    // A page now on an allowed site, attached on the client's socket so it arrives as auto-attach would bring it.
    private offer(info: TargetInfo): void {
        if (!this.autoAttach || info.type !== "page" || this.attaching.has(info.targetId) || this.shownPage(info.targetId) || !this.targetShown(info.targetId)) {
            return;
        }
        this.attaching.add(info.targetId);
        this.own("Target.attachToTarget", { targetId: info.targetId, flatten: true });
        // Settled by the attach event itself, which shows the page; a failed one is tried again on the next change.
        setTimeout(() => this.attaching.delete(info.targetId), 1_000).unref();
    }
}

const isTopPage = (session: Session): boolean => session.parent === undefined && session.type === "page";

/** The relay for one client socket, its own socket to the browser opened. */
export const createClientLink = (client: WebSocket, deps: ClientDeps): ClientLink => new Relay(client, deps);

export type { TargetInfo };
