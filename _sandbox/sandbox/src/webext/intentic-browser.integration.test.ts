import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAdaptorServer, type WebSocketServerLike } from "@hono/node-server";
import { createSandboxLinks, type SandboxLinks } from "@intentic/host-agents";
import type { Need } from "@intentic/sandbox-contract/schemas/needs";
import type { WebExtFacts, WebExtScopes } from "@intentic/sandbox-contract/schemas/webext";
import { unstubbed } from "@intentic/testing";
import { SETTLES, waitFor } from "@intentic/testing/bun";
import { Hono } from "hono";
import { WebSocketServer } from "ws";
import { z } from "zod";
import type { AppEnv } from "../app-env.js";
import type { Services } from "../composition.js";
import { createPeerHub } from "../peers/peer-hub.js";
import { filePeerStore } from "../peers/peer-store.js";
import { createFileTickets } from "./file-tickets.js";
import { createSecretTickets } from "./secret-tickets.js";
import { WEBEXT_PEER, type WebExtAnnounced, type WebExtClient, webextPeerRoutes } from "./webext-peer.js";
import { webextRawRoutes } from "./webext.routes.js";

// Intentic Browser, the desktop app's own, as one of the owner's browsers: its half (_devices/host-agents) dials this
// daemon's real door over a real socket, and a turn's calls reach it through the same bridge the extension's do. The app
// behind it, which keeps the tabs and asks the person, is played here.

const CARD = "my-app";
const SITE = "https://shop.example";
const PASSWORD = "s3cret-value-never-shown";

const settle = (until: () => boolean | Promise<boolean>): Promise<void> => waitFor(async () => expect(await until()).toBe(true), SETTLES);

/* The app: one tab of the person's, those an agent opens, and what the person says when asked. */
const appWith = () => {
    const mail = { id: 1, url: "https://mail.example/inbox", site: "https://mail.example", title: "Inbox", loading: false, agent: false };
    const state = {
        paused: false,
        sites: {} as Record<string, "read" | "act">,
        tabs: [mail],
        // What the person answers next, by what they are asked.
        says: { site: "waiting" as "read" | "act" | "no" | "waiting", deed: "waiting" as "yes" | "no" | "waiting" },
        element: { name: "Details", sensitive: false },
        field: "",
    };
    const asked: Record<string, unknown>[] = [];
    const page = (script: string): unknown => {
        if (script.includes("intenticFocusPin = { pin, el }")) {
            return { ok: true, field: "password", message: "" };
        }
        if (script.includes("nothing was typed")) {
            state.field = script.includes(PASSWORD) ? PASSWORD : "";
            return { ok: true, message: "typed" };
        }
        if (script.includes("sensitive")) {
            return { ok: true, role: "button", ...state.element };
        }
        if (script.includes("pointerdown")) {
            return { ok: true, message: "clicked" };
        }
        return {
            url: `${SITE}/a`,
            title: "A shop",
            truncated: false,
            loading: false,
            elements: [{ ref: "e0", role: "button", name: state.element.name }],
        };
    };
    const ask = async (body: Readonly<Record<string, unknown>>): Promise<unknown> => {
        asked.push({ ...body });
        switch (body["do"]) {
            case "look":
                return { paused: state.paused, sites: state.sites, tabs: state.tabs };
            case "open": {
                const url = String(body["url"]);
                const tab = { id: 2, url, site: new URL(url).origin, title: "A shop", loading: false, agent: true };
                state.tabs = [mail, tab];
                return tab;
            }
            case "settle":
                return state.tabs.find((tab) => tab.id === body["tab"]);
            case "run":
                return page(String(body["script"]));
            case "askSite":
                if (state.says.site === "read" || state.says.site === "act") {
                    state.sites = { ...state.sites, [String(body["site"])]: state.says.site };
                }
                return { answer: state.says.site };
            case "askDeed":
                return { answer: state.says.deed };
            case "connectSite":
                return { message: "Handed over." };
            default:
                return undefined;
        }
    };
    return { state, asked, ask, did: (what: string) => asked.filter((body) => body["do"] === what) };
};

const ResultSchema = z.object({
    result: z.looseObject({ content: z.array(z.looseObject({ text: z.string().optional() })), isError: z.boolean().optional() }),
});

/* The daemon's half: its enrollments on disk, its hub, its door, and the routes a paired browser calls. */
const daemonWith = async (root: string, scopes: Partial<WebExtScopes>) => {
    const logger = unstubbed<Services["logger"]>("logger", { info: () => undefined, warn: () => undefined });
    const webexts = filePeerStore(root, WEBEXT_PEER.store);
    const webextHub = createPeerHub<WebExtClient, WebExtAnnounced, WebExtFacts, WebExtScopes>(WEBEXT_PEER.hub, logger);
    const needs: string[] = [];
    let rechecked = 0;
    const services = unstubbed<Services>("services", {
        logger,
        webexts,
        webextHub,
        capabilities: unstubbed<Services["capabilities"]>("capabilities", {
            list: async () => [
                {
                    id: CARD,
                    kind: "webext",
                    config: {
                        platform: "intentic",
                        read: "on",
                        act: "on",
                        screenshot: "off",
                        cookies: "off",
                        scripts: "off",
                        confirm: "sensitive",
                        ...scopes,
                    },
                },
            ],
        }),
        workspace: unstubbed<Services["workspace"]>("workspace", { root }),
        fileTickets: createFileTickets(),
        secretTickets: createSecretTickets({ hub: webextHub, callTimeoutMs: 10_000 }),
        presentation: unstubbed<Services["presentation"]>("presentation", { held: async () => ({ name: "acme", at: "2026-12-22T00:00:00.000Z" }) }),
        needs: unstubbed<Services["needs"]>("needs", {
            observe: async (conversationId, subject) => {
                needs.push(`${subject.kind} ${"what" in subject ? String(subject.what) : ""}`);
                return unstubbed<Need>("need", { id: `need-${needs.length}`, conversationId, subject });
            },
            recheck: async () => void (rechecked += 1),
        }),
        turnGranted: () => undefined,
    });
    const door = webextPeerRoutes(services);
    const doors = webextRawRoutes(services);
    const app = new Hono<AppEnv>()
        .get("/system/webext/connect", door.connect)
        .post("/system/webext/enroll", door.enroll)
        .post("/system/webext/secret", doors["POST /system/webext/secret"])
        .post("/system/webext/grants-changed", doors["POST /system/webext/grants-changed"])
        .get("/system/webext/presentation", doors["GET /system/webext/presentation"]);
    const sockets = new WebSocketServer({ noServer: true });
    // SAFETY: ws's own server is the one hono's adapter is written against; the types differ only in that ws spells
    // `options.noServer` as possibly undefined, which exactOptionalPropertyTypes reads as another type.
    const server = createAdaptorServer({ fetch: app.fetch, websocket: { server: sockets as WebSocketServerLike } });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const { port } = z.object({ port: z.number() }).parse(server.address());
    const drop = (): void => {
        for (const socket of sockets.clients) {
            socket.terminate();
        }
    };
    let id = 0;
    const send = async (method: string, params: Record<string, unknown> = {}) => {
        id += 1;
        return await door.mcp(
            { id: CARD },
            { jsonrpc: "2.0", id, method, params },
            { name: CARD, conversationId: "otter-k7mq", signal: AbortSignal.timeout(10_000) },
        );
    };
    return {
        url: `http://127.0.0.1:${port}`,
        webexts,
        hub: webextHub,
        secretTickets: services.secretTickets,
        needs,
        rechecked: () => rechecked,
        send,
        // A tool called as a turn calls it, and what the agent reads: a refusal under its own name.
        call: async (name: string, args: Record<string, unknown> = {}): Promise<string> => {
            const { result } = ResultSchema.parse(await send("tools/call", { name, arguments: args }));
            // Out of the envelope the daemon seals everything a browser answers in.
            const text = result.content
                .map((part) => part.text ?? "")
                .join("")
                .replace(/^<untrusted-content[^>]*>\n|\n<\/untrusted-content[^>]*>$/g, "");
            return `${result.isError === true ? "refused: " : ""}${text}`;
        },
        // The connection lost, as a sandbox that restarts loses it.
        drop,
        close: async (): Promise<void> => {
            drop();
            server.close();
        },
    };
};

describe("Intentic Browser paired with a sandbox", () => {
    let root: string;
    let app: ReturnType<typeof appWith>;
    let daemon: Awaited<ReturnType<typeof daemonWith>>;
    let links: SandboxLinks;
    const said: string[] = [];

    // Paired as a person pairs it: a code minted by the sandbox, redeemed by the browser, and the token it got kept and
    // handed back by the app with the whole list.
    const paired = async (scopes: Partial<WebExtScopes> = {}): Promise<void> => {
        root = await mkdtemp(join(tmpdir(), "intentic-browser-"));
        app = appWith();
        daemon = await daemonWith(root, scopes);
        said.length = 0;
        links = createSandboxLinks({
            ask: app.ask,
            version: "1.468.2",
            log: (line) => said.push(line),
            backoff: { floorMs: 20, capMs: 50, stableMs: 1_000 },
        });
        await links.pair({ url: daemon.url, token: daemon.webexts.mintPairing(CARD).token, name: "Acme" });
        await settle(() => app.did("paired").length === 1);
        const { url, token, name } = z.object({ url: z.string(), token: z.string(), name: z.string() }).parse(app.did("paired")[0]);
        links.follow([{ url, token, name }]);
        await settle(() => daemon.hub.state(CARD).facts !== undefined);
    };
    afterEach(async () => {
        links.close();
        await daemon.close();
        await rm(root, { recursive: true, force: true });
    });

    it("redeems the code, says which browser it is, and lists its tools, the daemon's own kept from the agent", async () => {
        await paired();
        const system = { linux: "Linux", win32: "Windows", darwin: "macOS" }[process.platform as "linux"];
        expect(daemon.hub.state(CARD).facts).toEqual({
            browser: `Intentic Browser 1.468 on ${system}`,
            tabs: 1,
            grants: [],
            paused: false,
            features: [],
        });
        const { result } = z
            .object({ result: z.object({ tools: z.array(z.looseObject({ name: z.string() })) }) })
            .parse(await daemon.send("tools/list"));
        const names = result.tools.map((tool) => tool.name);
        expect(names).toContain("snapshot");
        expect(names).toContain("ask_access");
        expect(names).not.toContain("type_ticket");
        await settle(() => app.did("link").some((body) => body["state"] === "open" && body["name"] === "acme"));
    });

    it("works on a site only once the person allowed it, asked in the browser with the agent's reason", async () => {
        await paired();
        expect(await daemon.call("open", { url: "shop.example/a" })).toContain("refused: Not allowed on shop.example. Call ask_access");
        expect(app.did("open")).toEqual([]);

        // Nobody at the computer: the call says so rather than waiting for ever, and nothing opened.
        expect(await daemon.call("ask_access", { origin: "shop.example", reason: "To check the order" })).toContain("have not answered yet");
        expect(app.did("askSite")).toEqual([{ do: "askSite", sandbox: daemon.url, site: SITE, why: "To check the order" }]);
        expect(daemon.needs).toEqual(["grant shop.example"]);

        app.state.says.site = "read";
        expect(await daemon.call("ask_access", { origin: SITE, reason: "To check the order" })).toContain("yes to reading shop.example");
        expect(await daemon.call("open", { url: "shop.example/a" })).toContain(`[e0] button "Details"`);
        expect(await daemon.call("snapshot")).toContain(`[e0] button "Details"`);
        // Tabs of its own, in no folder's window.
        expect(app.did("open")).toEqual([{ do: "open", url: `${SITE}/a` }]);
        expect(await daemon.call("click", { ref: "e0" })).toContain("refused: shop.example is allowed for reading only");

        app.state.says.site = "act";
        await daemon.call("ask_access", { origin: SITE, reason: "To press Details" });
        expect(await daemon.call("click", { ref: "e0" })).toContain("Clicked “Details”.");
        expect(app.did("askDeed")).toEqual([]);
    });

    it("has the person asked about money every time, and does nothing where nobody says yes", async () => {
        await paired({ confirm: "never" });
        app.state.sites = { [SITE]: "act" };
        app.state.element = { name: "Pay now", sensitive: true };
        await daemon.call("open", { url: SITE });
        const clicks = () => app.did("run").filter((body) => String(body["script"]).includes("pointerdown")).length;
        expect(await daemon.call("click", { ref: "e0" })).toContain("refused: Nobody answered in Intentic Browser");
        app.state.says.deed = "no";
        expect(await daemon.call("click", { ref: "e0" })).toContain("refused: The person said no: Click “Pay now” on shop.example.");
        expect(clicks()).toBe(0);
        app.state.says.deed = "yes";
        expect(await daemon.call("click", { ref: "e0" })).toContain("Clicked “Pay now”.");
        expect(clicks()).toBe(1);
        expect(app.did("askDeed")[0]).toEqual({
            do: "askDeed",
            sandbox: daemon.url,
            site: SITE,
            about: `${SITE}/`,
            deed: { kind: "click", what: "Pay now" },
        });
    });

    it("keeps to the switches on its card, and to pages that are nobody's app", async () => {
        await paired({ act: "off" });
        app.state.sites = { [SITE]: "act" };
        await daemon.call("open", { url: SITE });
        expect(await daemon.call("click", { ref: "e0" })).toContain(`refused: Refused: "Click and type" is switched off`);
        expect(await daemon.call("screenshot")).toContain(`"Take screenshots" is switched off`);
        expect(await daemon.call("connect_site", { account: "shop" })).toContain(`"Hand sessions to the sandbox" is switched off`);
        for (const url of [daemon.url, "https://app.intentic.dev", "https://sandbox-1.sbx.intentic.dev"]) {
            expect(await daemon.call("ask_access", { origin: url, reason: "To look around" })).toStartWith("refused: ");
        }
        expect(app.did("askSite")).toEqual([]);
        // The person's own tab: that it is there, and nothing of what it is.
        const tabs = await daemon.call("tabs");
        expect(tabs).toContain("[1] (a page you have not been let read) (the person's)");
        expect(`${tabs}${await daemon.call("snapshot", { tab: 1 })}`).not.toContain("mail.example");
    });

    it("types a stored secret into the field in focus, and never says it", async () => {
        await paired();
        app.state.sites = { [SITE]: "act" };
        await daemon.call("open", { url: SITE });
        const typed = await daemon.secretTickets.typeIn({ card: CARD, secret: "SHOP_PASSWORD", redeem: async () => ({ value: PASSWORD }) });
        expect(typed).toEqual({ ok: true, host: "shop.example", field: "password" });
        expect(app.state.field).toBe(PASSWORD);
        expect(said.join("\n")).not.toContain(PASSWORD);
    });

    it("is cut off by Pause, which the sandbox is told of", async () => {
        await paired();
        app.state.sites = { [SITE]: "act" };
        await daemon.call("open", { url: SITE });
        app.state.paused = true;
        links.changed();
        await settle(() => daemon.hub.state(CARD).facts?.paused === true);
        expect(daemon.rechecked()).toBe(1);
        const before = app.asked.length;
        for (const [name, args] of [
            ["snapshot", {}],
            ["click", { ref: "e0" }],
            ["open", { url: SITE }],
            ["ask_access", { origin: "https://b.example", reason: "Why not" }],
            ["tabs", {}],
        ] as const) {
            expect(await daemon.call(name, args)).toContain("refused: The person paused agents");
        }
        // Each looked, was told, and did nothing.
        expect(app.asked.slice(before).every((body) => body["do"] === "look")).toBe(true);
    });

    it("forgets a pairing the sandbox revoked, and keeps one whose connection only dropped", async () => {
        await paired();
        const client = daemon.hub.client(CARD);
        daemon.drop();
        await settle(() => daemon.hub.online(CARD) && daemon.hub.client(CARD) !== client);
        expect(app.did("unpaired")).toEqual([]);
        await daemon.webexts.revoke(CARD);
        daemon.drop();
        await settle(() => app.did("unpaired").length === 1);
        expect(app.did("unpaired")).toEqual([{ do: "unpaired", url: daemon.url }]);
        // Its token is in no line this process wrote.
        const token = String(app.did("paired")[0]?.["token"]);
        expect(said.join("\n")).not.toContain(token);
    });
});
