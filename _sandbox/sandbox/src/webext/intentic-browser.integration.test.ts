import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAdaptorServer, type WebSocketServerLike } from "@hono/node-server";
import { collect, createSandboxLinks, type SandboxLinks, type SandboxTool } from "@intentic/host-agents";
import { textResult, tool as mcpTool } from "@intentic/sandbox-contract/peer-mcp-server";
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
import { stateRelPath } from "../state-paths.js";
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
const PNG = Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.from("a picture")]);
const SHELF = stateRelPath(".intentic/records/artifacts/");
const SCRIPT = `// ==UserScript==
// @name     Sizes
// @match    ${SITE}/*
// @connect  api.shop.example
// @run-at   document-start
// ==/UserScript==
intentic.log("here");`;

const settle = (until: () => boolean | Promise<boolean>): Promise<void> => waitFor(async () => expect(await until()).toBe(true), SETTLES);

// The last argument one of @intentic/browser's page functions was called with: a script here is that function's own text, called.
const lastArgument = (script: string): unknown => JSON.parse(/, ("(?:[^"\\]|\\.)*")\)$/.exec(script)?.[1] ?? "null");

/* The app: one tab of the person's, those an agent opens, and what the person says when asked. */
const appWith = () => {
    const mail = { id: 1, url: "https://mail.example/inbox", site: "https://mail.example", title: "Inbox", loading: false, agent: false };
    const state = {
        paused: false,
        sites: {} as Record<string, "read" | "act">,
        tabs: [mail],
        // What the person answers next, by what they are asked.
        says: {
            site: "waiting" as "read" | "act" | "no" | "waiting",
            deed: "waiting" as "yes" | "no" | "waiting",
            script: "waiting" as "yes" | "no" | "waiting",
        },
        element: { name: "Details", sensitive: false },
        field: "",
        // What the site answers for a file's address, and what reached the page's own file input.
        file: { data: PNG as Buffer, type: "image/png", attachment: false },
        given: Buffer.alloc(0),
        scripts: [] as {
            id: string;
            name: string;
            version: string;
            hash: string;
            sites: string[];
            mine: boolean;
            by: string;
            stopped: null | { why: string };
        }[],
    };
    const asked: Record<string, unknown>[] = [];
    // The page functions a file crosses by (@intentic/browser in-page/media.ts), whose own work in a page that package tests.
    const files = (script: string): unknown => {
        if (script.includes("holds no picture")) {
            return { ok: true, url: `${SITE}/frame.png`, kind: "image", name: "The frame", message: "" };
        }
        if (script.includes("The page's own request")) {
            const { data, type, attachment } = state.file;
            return { ok: true, bytes: data.byteLength, type, attachment, message: "" };
        }
        if (script.includes("blob.slice(")) {
            return { ok: true, data: state.file.data.toString("base64") };
        }
        if (script.includes("is not a file input")) {
            return { ok: true, message: "" };
        }
        if (script.includes("intenticFileParts.parts.push")) {
            state.given = Buffer.concat([state.given, Buffer.from(String(lastArgument(script)), "base64")]);
            return true;
        }
        return script.includes("DataTransfer") ? { ok: true, message: "attached" } : undefined;
    };
    const page = (script: string): unknown => {
        // Filling a field, which answers nothing where the page took the text as it is.
        if (script.includes("var field = landed(")) {
            return null;
        }
        const file = files(script);
        if (file !== undefined) {
            return file;
        }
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
            case "lendSite":
                return { message: "Signed in." };
            case "scripts":
                return { scripts: state.scripts, waiting: [] };
            case "askScript": {
                const { name, version, hash, sites } = ScriptAskedSchema.parse(body["script"]);
                if (state.says.script === "yes") {
                    state.scripts = [{ id: "s1", name, version, hash, sites, mine: true, by: "Acme", stopped: null }];
                }
                return { answer: state.says.script };
            }
            case "scriptLog":
                return { log: [{ at: Date.UTC(2026, 11, 22, 9, 30), level: "error", text: "x is not defined", page: "shop.example/a" }] };
            case "tryScript":
                return { parsed: true, ok: true, value: "3", logs: [{ level: "log", text: "here" }] };
            default:
                return undefined;
        }
    };
    return { state, asked, ask, did: (what: string) => asked.filter((body) => body["do"] === what) };
};

const ScriptAskedSchema = z.looseObject({ name: z.string(), version: z.string(), hash: z.string(), sites: z.array(z.string()) });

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
        .post("/system/webext/media", doors["POST /system/webext/media"])
        .post("/system/webext/file", doors["POST /system/webext/file"])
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

// A site kit's tool, as the process around the links brings one (_devices/local-files, chatgpt/): here only what it is handed.
const KIT: SandboxTool = {
    needs: ["read", "act"],
    tool: mcpTool({
        name: "chatgpt_send",
        description: "",
        effect: "write",
        input: z.object({ files: z.array(z.string()), tickets: z.array(z.string()).default([]) }),
        run: async ({ tickets }, desk) => {
            const files = await Promise.all(tickets.map((ticket) => collect(desk, ticket)));
            return textResult(files.map(({ name, data }) => `${name} ${data.byteLength}`).join(", "));
        },
    }),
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
            tools: [KIT],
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
            features: ["user-scripts"],
        });
        const { result } = z
            .object({ result: z.object({ tools: z.array(z.looseObject({ name: z.string() })) }) })
            .parse(await daemon.send("tools/list"));
        const names = result.tools.map((tool) => tool.name);
        expect(names).toContain("snapshot");
        expect(names).toContain("ask_access");
        for (const added of ["lend_site", "save_media", "upload_file", "scripts", "script_try", "script_install", "script_update", "chatgpt_send"]) {
            expect(names).toContain(added);
        }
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

    it("saves what a page shows into the sandbox, and of an address only what a page would hand out", async () => {
        await paired();
        app.state.sites = { [SITE]: "read" };
        await daemon.call("open", { url: SITE });
        const shelf = join(root, SHELF, "chrome");
        expect(await daemon.call("save_media", { ref: "e0" })).toContain(`(image/png) to ${join(shelf, "The-frame.png")}`);
        expect(await readFile(join(shelf, "The-frame.png"))).toEqual(PNG);

        // An address could be any of the site's answers, fetched with the person's sign-in: that is acting there.
        expect(await daemon.call("save_media", { url: `${SITE}/api/me` })).toContain("refused: shop.example is allowed for reading only");
        app.state.sites = { [SITE]: "act" };
        app.state.file = { data: Buffer.from(`{"orders":[]}`), type: "application/json", attachment: false };
        expect(await daemon.call("save_media", { url: "/api/me" })).toContain("refused: That address answered with application/json");
        app.state.file = { data: Buffer.from("<!doctype html><p>Sign in</p>"), type: "image/png", attachment: false };
        expect(await daemon.call("save_media", { url: "/a.png" })).toContain("refused: That address answered with a web page");
        app.state.file = { data: Buffer.from("a,b"), type: "text/csv", attachment: true };
        expect(await daemon.call("save_media", { url: "/export", name: "orders" })).toContain(join(shelf, "orders."));
        expect(await daemon.call("save_media", {})).toContain("refused: ");
        expect(await daemon.call("save_media", { url: "https://unasked.example/a.png", tab: 1 })).toContain("refused: ");
    });

    it("gives a page a sandbox's file only from the shelf, and only on a yes to its name and size, every time", async () => {
        await paired({ confirm: "never" });
        app.state.sites = { [SITE]: "act" };
        await daemon.call("open", { url: SITE });
        await writeFile(join(root, "secrets.txt"), "no");
        expect(await daemon.call("upload_file", { ref: "e0", path: "secrets.txt" })).toContain("secrets.txt is not on the artifacts shelf");
        const path = join(SHELF, "receipt.pdf");
        await mkdir(join(root, SHELF), { recursive: true });
        await writeFile(join(root, path), "%PDF-1.7 a receipt");
        expect(app.did("askDeed")).toEqual([]);

        // A ticket of the agent's own making is not one: the daemon puts its own in its place.
        app.state.says.deed = "no";
        expect(await daemon.call("upload_file", { ref: "e0", path, ticket: "mine" })).toContain("refused: The person said no");
        app.state.says.deed = "waiting";
        expect(await daemon.call("upload_file", { ref: "e0", path })).toContain("refused: Nobody answered in Intentic Browser");
        expect(app.state.given.byteLength).toBe(0);
        app.state.says.deed = "yes";
        expect(await daemon.call("upload_file", { ref: "e0", path })).toContain("Attached “receipt.pdf” (18 bytes)");
        expect(app.state.given.toString()).toBe("%PDF-1.7 a receipt");
        expect(app.did("askDeed").map((body) => body["deed"])).toEqual(
            [1, 2, 3].map(() => ({ kind: "upload", what: "receipt.pdf", text: "18 bytes" })),
        );

        app.state.sites = { [SITE]: "read" };
        expect(await daemon.call("upload_file", { ref: "e0", path })).toContain("refused: shop.example is allowed for reading only");
        expect(app.did("askDeed")).toHaveLength(3);
    });

    it("hands a site kit the files its call names, a ticket each", async () => {
        await paired();
        await mkdir(join(root, SHELF), { recursive: true });
        await writeFile(join(root, SHELF, "a.txt"), "one");
        await writeFile(join(root, SHELF, "b.txt"), "three");
        const named = (names: readonly string[]) => ({ files: names.map((name) => join(SHELF, name)) });
        expect(await daemon.call("chatgpt_send", named(["a.txt", "b.txt"]))).toBe("a.txt 3, b.txt 5");
        expect(await daemon.call("chatgpt_send", named(["a.txt", "c.txt"]))).toContain("refused: ");
    });

    it("borrows a sandbox account's sign-in behind the card's switch, for the site in front alone", async () => {
        await paired({ cookies: "on" });
        app.state.sites = { [SITE]: "read" };
        await daemon.call("open", { url: SITE });
        expect(await daemon.call("lend_site", { account: "shop" })).toBe("Signed in.");
        // The app asks, moves the cookies and says how it went: nothing of them comes through here.
        expect(app.did("lendSite")).toEqual([{ do: "lendSite", sandbox: daemon.url, tab: 2, on: SITE, account: "shop" }]);
        app.state.sites = {};
        expect(await daemon.call("lend_site", { account: "shop" })).toContain("refused: Not allowed on shop.example");
        expect(app.did("lendSite")).toHaveLength(1);
    });

    it("keeps files, sign-ins and scripts behind the card's switches", async () => {
        await paired({ act: "off" });
        app.state.sites = { [SITE]: "act" };
        await daemon.call("open", { url: SITE });
        await mkdir(join(root, SHELF), { recursive: true });
        await writeFile(join(root, SHELF, "a.txt"), "one");
        expect(await daemon.call("upload_file", { ref: "e0", path: join(SHELF, "a.txt") })).toContain(`"Click and type" is switched off`);
        expect(await daemon.call("save_media", { url: "/a.png" })).toContain(`"Click and type" is switched off`);
        expect(await daemon.call("lend_site", { account: "shop" })).toContain(`"Hand sessions to the sandbox" is switched off`);
        expect(await daemon.call("script_install", { source: SCRIPT })).toContain("is switched off");
        expect(await daemon.call("script_try", { source: SCRIPT })).toContain("is switched off");
        expect(await daemon.call("scripts")).toContain("is switched off");
        expect(app.asked.filter(({ do: what }) => ["askDeed", "askScript", "tryScript", "lendSite"].includes(String(what)))).toEqual([]);
    });

    it("installs a script only on the person's own click, on sites its agent may act on, and says what no engine here holds it to", async () => {
        await paired({ scripts: "on" });
        expect(await daemon.call("script_install", { source: SCRIPT })).toContain("refused: A script runs only on sites you may click and type on.");
        app.state.sites = { [SITE]: "act" };
        expect(await daemon.call("script_install", { source: `alert(1)` })).toContain("refused: ");
        expect(app.did("askScript")).toEqual([]);

        const REACH = "This browser cannot hold a script to the hosts its @connect names";
        const waiting = await daemon.call("script_install", { source: SCRIPT, from: "userscripts/sizes.user.js" });
        expect(waiting).toContain(`"Sizes" is waiting for the person in Intentic Browser`);
        expect(waiting).toContain(REACH);
        expect(waiting).toContain("@run-at document-start runs as early as this browser can");
        expect(app.did("askScript")[0]).toMatchObject({
            sandbox: daemon.url,
            script: {
                name: "Sizes",
                sites: [SITE],
                connects: ["api.shop.example"].map((host) => expect.stringContaining(host)),
                source: SCRIPT,
                from: "userscripts/sizes.user.js",
            },
        });
        app.state.says.script = "no";
        expect(await daemon.call("script_install", { source: SCRIPT })).toContain(`The person declined "Sizes"`);
        expect(await daemon.call("scripts")).toContain("No scripts are installed in this browser.");

        app.state.says.script = "yes";
        expect(await daemon.call("script_install", { source: SCRIPT })).toContain(`The person installed "Sizes". It runs on shop.example`);
        expect(await daemon.call("scripts")).toContain(`[s1] Sizes`);
        expect(await daemon.call("script_logs", { id: "s1" })).toContain("09:30:00 error shop.example/a  x is not defined");
        // Every update is reviewed: none goes in without being asked about.
        expect(await daemon.call("script_update", { id: "s1", source: `${SCRIPT}\nmore();` })).toContain(`The person accepted the update to "Sizes"`);
        expect(app.did("askScript").at(-1)).toMatchObject({ replaces: "s1" });
        app.state.scripts = app.state.scripts.map((script) => ({ ...script, stopped: { why: "person" } }));
        expect(await daemon.call("script_toggle", { id: "s1", on: true })).toContain(`refused: The person turned "Sizes" off.`);
        app.state.scripts = app.state.scripts.map((script) => ({ ...script, mine: false }));
        expect(await daemon.call("script_remove", { id: "s1" })).toContain(`refused: "Sizes" was installed from Acme.`);
        expect([...app.did("turnScript"), ...app.did("removeScript")]).toEqual([]);
    });

    it("tries a script on a page only on a yes, which holds a while for that site", async () => {
        await paired({ scripts: "on", confirm: "never" });
        app.state.sites = { [SITE]: "act" };
        await daemon.call("open", { url: SITE });
        expect(await daemon.call("script_try", { source: `1 + 2` })).toContain("refused: Nobody answered in Intentic Browser");
        expect(app.did("tryScript")).toEqual([]);
        app.state.says.deed = "yes";
        const tried = await daemon.call("script_try", { source: `1 + 2` });
        expect(tried).toContain("and returned 3");
        expect(tried).toContain("log   here");
        expect(tried).toContain("it can send what it sees anywhere");
        await daemon.call("script_try", { source: `1 + 2` });
        expect(app.did("askDeed").map((body) => body["deed"])).toEqual([1, 2].map(() => ({ kind: "try", text: "15" })));
        expect(app.did("tryScript")).toHaveLength(2);
        expect(app.did("tryScript")[0]).toMatchObject({ sandbox: daemon.url, tab: 2, on: SITE });
    });

    it("tells the app what each call did, with nothing of what was typed or a page said", async () => {
        await paired({ confirm: "never" });
        app.state.sites = { [SITE]: "act" };
        await daemon.call("open", { url: `${SITE}/a?token=abc` });
        await daemon.call("fill", { ref: "e0", text: "4111 1111" });
        await daemon.call("screenshot");
        await daemon.secretTickets.typeIn({ card: CARD, secret: "SHOP_PASSWORD", redeem: async () => ({ value: PASSWORD }) });
        const told = app.did("did");
        expect(told.map(({ tool: called, what, site, ok }) => [called, what, site, ok])).toEqual([
            ["open", "shop.example/a", SITE, true],
            ["fill", "Details", SITE, true],
            ["screenshot", undefined, undefined, false],
            ["type_ticket", undefined, SITE, true],
        ]);
        expect(told.every((body) => body["sandbox"] === daemon.url)).toBe(true);
        for (const kept of ["4111", "token", PASSWORD]) {
            expect(JSON.stringify(told)).not.toContain(kept);
        }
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
        // Each looked, was told, and did nothing; the person's list says it was refused.
        const during = app.asked.slice(before).filter((body) => body["do"] !== "look");
        expect(during.map(({ do: what, tool: called, ok }) => [what, called, ok])).toEqual(
            ["snapshot", "click", "open", "ask_access", "tabs"].map((name) => ["did", name, false]),
        );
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
