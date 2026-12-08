import { pollUntil } from "@intentic/base/async";
import { WebSocket } from "ws";
import { z } from "zod";
import { type CdpMessage, cdpFrame, cdpMessageOf } from "./cdp-line.js";
import type { JsonFields, SitePolicy } from "./cdp-site-rules.js";
import { FakeBrowser } from "./fake-cdp-browser.testing.js";
import { type SiteFilterProxy, startSiteFilterProxy } from "./site-filter-proxy.js";

// The site-filtering proxy against a fake browser speaking the flattened protocol Playwright's connectOverCDP uses: what
// the agent's client sees of the owner's browser (only the allowed sites' pages and its own blank ones), what reaches
// the browser (nothing that names a refused site, nothing browser-wide), what happens when a page moves or the owner
// changes their mind, and the marker on each page the agent holds.

const refusal = (host: string | undefined): string => (host === undefined ? "paused by the owner" : `refused: ${host}`);
const MARKER = "An agent of test-box is using this page";

interface Answer {
    readonly result?: JsonFields | undefined;
    readonly error?: { readonly message: string } | undefined;
}

interface Client {
    readonly send: (method: string, params?: JsonFields, sessionId?: string) => Promise<Answer>;
    readonly events: CdpMessage[];
    readonly close: () => void;
}

const AnswerSchema = z.looseObject({ result: z.record(z.string(), z.custom<JsonFields[string]>()).optional(), error: z.looseObject({ message: z.string() }).optional() });

const connect = async (endpoint: string): Promise<Client> => {
    const socket = new WebSocket(endpoint);
    await new Promise<void>((resolve, reject) => {
        socket.once("open", () => resolve());
        socket.once("error", reject);
    });
    const waiting = new Map<number, (answer: Answer) => void>();
    const events: CdpMessage[] = [];
    let nextId = 1;
    socket.on("message", (raw) => {
        const message = cdpMessageOf(raw);
        if (message?.id === undefined) {
            if (message !== undefined) {
                events.push(message);
            }
            return;
        }
        waiting.get(message.id)?.(AnswerSchema.parse(message));
        waiting.delete(message.id);
    });
    return {
        send: (method, params = {}, sessionId) =>
            new Promise((resolve) => {
                const id = nextId++;
                waiting.set(id, resolve);
                socket.send(cdpFrame({ id, method, params }, sessionId));
            }),
        events,
        close: () => socket.close(),
    };
};

const until = async (check: () => boolean): Promise<void> => {
    expect(await pollUntil(check, { intervalMs: 5, timeoutMs: 3_000 })).toBe(true);
};

const AttachedSchema = z.looseObject({ sessionId: z.string(), targetInfo: z.looseObject({ targetId: z.string(), url: z.string() }) });
const DetachedSchema = z.looseObject({ sessionId: z.string() });

// The targets the client was shown at the browser's level, by id, with their sessions.
const shown = (client: Client, parent?: string): Map<string, string> =>
    new Map(
        client.events
            .filter((event) => event.method === "Target.attachedToTarget" && event.sessionId === parent)
            .map((event) => AttachedSchema.parse(event.params))
            .map((event) => [event.targetInfo.targetId, event.sessionId]),
    );
const detachedSessions = (client: Client): string[] =>
    client.events.filter((event) => event.method === "Target.detachedFromTarget").map((event) => DetachedSchema.parse(event.params).sessionId);
const sessionOf = (client: Client, targetId: string): string => shown(client).get(targetId) ?? "";

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
    for (const cleanup of cleanups.splice(0).toReversed()) {
        await cleanup();
    }
});

interface Setup {
    readonly browser: FakeBrowser;
    readonly proxy: SiteFilterProxy;
    readonly client: Client;
    readonly policy: { paused: boolean; sites: string[] };
}

// A proxy in front of `browser` allowing `sites`, with one client that has asked for auto-attach as Playwright does.
const attach = async (browser: FakeBrowser, sites: string[]): Promise<Setup> => {
    const policy = { paused: false, sites };
    const proxy = await startSiteFilterProxy({ upstream: browser.endpoint, policy: (): SitePolicy => policy, refusal, marker: MARKER });
    cleanups.push(() => proxy.close());
    const client = await connect(proxy.endpoint);
    cleanups.push(() => client.close());
    expect((await client.send("Browser.getVersion")).result?.["product"]).toBe("Chrome/140.0.0.0");
    await client.send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true });
    return { browser, proxy, client, policy };
};

const fakeBrowser = async (): Promise<FakeBrowser> => {
    const browser = await FakeBrowser.start();
    cleanups.push(() => browser.close());
    return browser;
};

describe("what the agent's client sees of the owner's browser", () => {
    it("is only the allowed sites' pages: every other one is let go of, unseen", async () => {
        const browser = await fakeBrowser();
        const repo = browser.addTarget("https://github.com/owner/repo");
        const docs = browser.addTarget("https://docs.github.com/en");
        const mail = browser.addTarget("https://mail.google.com/mail/u/0");
        const newTab = browser.addTarget("chrome://newtab/");
        const lookalike = browser.addTarget("https://github.com.evil.example/login");
        const { client } = await attach(browser, ["github.com"]);

        expect([...shown(client).keys()].toSorted()).toEqual([docs, repo].toSorted());
        // Each hidden page was attached by the browser and let go of on the client's own socket.
        await until(() => browser.reached("Target.detachFromTarget").filter((entry) => entry.connection === 1).length === 3);
        const hiddenTargets = browser
            .reached("Target.detachFromTarget")
            .filter((entry) => entry.connection === 1)
            .map((entry) => entry.params["sessionId"]);
        expect(hiddenTargets).toHaveLength(3);
        expect([mail, newTab, lookalike].some((targetId) => shown(client).has(targetId))).toBe(false);
        const listed = (await client.send("Target.getTargets")).result?.["targetInfos"];
        expect(z.array(z.looseObject({ targetId: z.string() })).parse(listed).map((info) => info.targetId).toSorted()).toEqual([docs, repo].toSorted());
    });

    it("gets a tab the owner opens on an allowed site; one on any other site runs on as if nobody had attached", async () => {
        const browser = await fakeBrowser();
        const { client } = await attach(browser, ["github.com"]);
        const bank = browser.openTab("https://bank.example/accounts");
        await until(() => browser.reached("Runtime.runIfWaitingForDebugger").length === 1);
        await until(() => browser.reached("Target.detachFromTarget").some((entry) => entry.connection === 1));
        const ownTab = browser.openTab("https://github.com/new");
        await until(() => shown(client).has(ownTab));
        expect(shown(client).has(bank)).toBe(false);
    });

    it("gets a page that arrives on an allowed site later, and a blank popup a shown page opened", async () => {
        const browser = await fakeBrowser();
        const newTab = browser.addTarget("chrome://newtab/");
        const repo = browser.addTarget("https://github.com/owner/repo");
        const { client } = await attach(browser, ["github.com"]);
        browser.navigate(newTab, "https://github.com/later");
        await until(() => shown(client).has(newTab));
        const popup = browser.openTab("about:blank", repo);
        await until(() => shown(client).has(popup));
        const stranger = browser.openTab("about:blank");
        // The popup waits for the client's own word; the stranger is let run on by the proxy.
        await until(() => browser.reached("Runtime.runIfWaitingForDebugger").length === 1);
        expect(shown(client).has(stranger)).toBe(false);
    });

    it("gets a frame of a shown page unless it is on a refused site", async () => {
        const browser = await fakeBrowser();
        const repo = browser.addTarget("https://github.com/owner/repo");
        const blankFrame = browser.addTarget("about:blank", { type: "iframe", parent: repo });
        const google = browser.addTarget("https://accounts.google.com/frame", { type: "iframe", parent: repo });
        const { client } = await attach(browser, ["github.com"]);
        const page = sessionOf(client, repo);
        await client.send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }, page);
        await until(() => shown(client, page).has(blankFrame));
        await until(() => browser.reached("Target.detachFromTarget").some((entry) => entry.sessionId === page));
        expect(shown(client, page).has(google)).toBe(false);
    });
});

describe("what the agent's client may do", () => {
    it("opens a blank page of its own and goes to allowed sites; a refused site is refused with the sentence and reaches nothing", async () => {
        const browser = await fakeBrowser();
        const { client } = await attach(browser, ["github.com"]);
        const created = await client.send("Target.createTarget", { url: "about:blank" });
        const targetId = z.string().parse(created.result?.["targetId"]);
        // Its attach reached the client before the answer, as Playwright needs to find the page it asked for.
        expect(shown(client).has(targetId)).toBe(true);
        const page = sessionOf(client, targetId);

        expect((await client.send("Page.navigate", { url: "https://mail.google.com/mail" }, page)).error?.message).toBe("refused: mail.google.com");
        expect(browser.reached("Page.navigate")).toEqual([]);
        expect((await client.send("Page.navigate", { url: "https://github.com/owner/repo" }, page)).error).toBeUndefined();
        expect(browser.reached("Page.navigate")).toHaveLength(1);
        expect((await client.send("Page.navigate", { url: "file:///etc/passwd" }, page)).error?.message).toBe("refused: file://");

        expect((await client.send("Target.createTarget", { url: "https://www.bank.example/login" })).error?.message).toBe("refused: bank.example");
        expect(browser.reached("Target.createTarget")).toHaveLength(1);
    });

    it("cannot reach a hidden page by its id", async () => {
        const browser = await fakeBrowser();
        const mail = browser.addTarget("https://mail.google.com/mail/u/0");
        const { client } = await attach(browser, ["github.com"]);
        expect((await client.send("Target.attachToTarget", { targetId: mail, flatten: true })).error?.message).toBe("refused: mail.google.com");
        expect((await client.send("Target.getTargetInfo", { targetId: mail })).error?.message).toBe("No target with given id found");
        expect((await client.send("Target.closeTarget", { targetId: mail })).error?.message).toBe("No target with given id found");
        expect((await client.send("Target.activateTarget", { targetId: mail })).error?.message).toBe("No target with given id found");
        expect((await client.send("Target.attachToTarget", { targetId: mail })).error?.message).toContain("flatten: true");
        expect(browser.reached("Target.attachToTarget").filter((entry) => entry.connection === 1)).toEqual([]);
        expect(browser.reached("Target.closeTarget")).toEqual([]);
    });

    it("is refused every read and act beyond one page's site, and the owner's download setting is left alone", async () => {
        const browser = await fakeBrowser();
        const repo = browser.addTarget("https://github.com/owner/repo");
        const { client } = await attach(browser, ["github.com"]);
        const page = sessionOf(client, repo);
        const beyond = /reads or acts beyond one page's own site/;
        for (const method of ["Storage.getCookies", "Network.getAllCookies", "Browser.grantPermissions", "Browser.setPermission", "Target.attachToBrowserTarget", "Target.exposeDevToolsProtocol", "Target.createBrowserContext", "Browser.close", "Storage.clearCookies"]) {
            expect((await client.send(method, {})).error?.message).toMatch(beyond);
        }
        for (const method of ["Storage.getCookies", "Storage.clearDataForOrigin", "Network.getAllCookies", "Network.clearBrowserCookies", "Security.setIgnoreCertificateErrors", "ServiceWorker.enable", "Extensions.loadUnpacked", "Browser.grantPermissions"]) {
            expect((await client.send(method, { origin: "https://github.com" }, page)).error?.message).toMatch(beyond);
        }
        expect((await client.send("Network.setCookie", { name: "a", value: "b", url: "https://bank.example/" }, page)).error?.message).toBe("refused: bank.example");
        expect((await client.send("Network.setCookies", { cookies: [{ name: "a", value: "b", domain: ".bank.example" }] }, page)).error?.message).toBe("refused: bank.example");
        expect((await client.send("DOMStorage.getDOMStorageItems", { storageId: { securityOrigin: "https://mail.google.com", isLocalStorage: true } }, page)).error?.message).toBe("refused: mail.google.com");
        expect((await client.send("Fetch.continueRequest", { requestId: "1", url: "https://bank.example/transfer" }, page)).error?.message).toBe("refused: bank.example");
        expect((await client.send("Target.setAutoAttach", { autoAttach: true, flatten: false })).error?.message).toContain("flatten: true");

        // Asked without urls, a page's cookies are its own page's, never a frame's from another site.
        expect((await client.send("Network.getCookies", {}, page)).error).toBeUndefined();
        expect(browser.reached("Network.getCookies").map((entry) => entry.params["urls"])).toEqual([["https://github.com/owner/repo"]]);
        expect((await client.send("Browser.setDownloadBehavior", { behavior: "allowAndName", downloadPath: "/tmp/x" })).result).toEqual({});

        const reached = new Set(browser.received.filter((entry) => entry.connection === 1).map((entry) => entry.method));
        for (const method of ["Storage.getCookies", "Network.getAllCookies", "Browser.grantPermissions", "Network.setCookie", "Network.setCookies", "DOMStorage.getDOMStorageItems", "Fetch.continueRequest", "Browser.setDownloadBehavior", "Security.setIgnoreCertificateErrors", "ServiceWorker.enable"]) {
            expect(reached.has(method)).toBe(false);
        }
        // What a page does within itself goes through.
        expect((await client.send("Runtime.evaluate", { expression: "document.title" }, page)).error).toBeUndefined();
        expect(browser.reached("Runtime.evaluate").some((entry) => entry.connection === 1)).toBe(true);
    });

    it("reads a page's history with entries on refused sites blanked, and cannot jump back to one", async () => {
        const browser = await fakeBrowser();
        const repo = browser.addTarget("https://github.com/x");
        const target = browser.targets.get(repo);
        if (target !== undefined) {
            target.history = [
                { id: 90, url: "https://bank.example/statement" },
                { id: 91, url: "https://github.com/x" },
            ];
        }
        const { client } = await attach(browser, ["github.com"]);
        const page = sessionOf(client, repo);
        const history = (await client.send("Page.getNavigationHistory", {}, page)).result;
        const entries = z.array(z.looseObject({ id: z.number(), url: z.string(), title: z.string() })).parse(history?.["entries"]);
        expect(entries.map((entry) => [entry.id, entry.url, entry.title])).toEqual([
            [90, "about:blank", ""],
            [91, "https://github.com/x", "title of https://github.com/x"],
        ]);
        expect((await client.send("Page.navigateToHistoryEntry", { entryId: 90 }, page)).error?.message).toBe("refused: bank.example");
        expect((await client.send("Page.navigateToHistoryEntry", { entryId: 999 }, page)).error?.message).toContain("Read the page's history first");
        expect((await client.send("Page.navigateToHistoryEntry", { entryId: 91 }, page)).error).toBeUndefined();
        expect(browser.reached("Page.navigateToHistoryEntry").map((entry) => entry.params["entryId"])).toEqual([91]);
    });
});

describe("a page that leaves the allowed sites", () => {
    it("is taken away: let go of upstream, the client told it detached, and nothing of the new site reaches it", async () => {
        const browser = await fakeBrowser();
        const repo = browser.addTarget("https://github.com/owner/repo");
        const { client, proxy } = await attach(browser, ["github.com"]);
        const page = sessionOf(client, repo);
        browser.navigate(repo, "https://bank.example/accounts");
        await until(() => detachedSessions(client).includes(page));
        await until(() => browser.reached("Target.detachFromTarget").some((entry) => entry.connection === 1 && entry.params["sessionId"] === page));
        expect(client.events.some((event) => event.method === "Page.frameNavigated" && JSON.stringify(event.params).includes("bank.example"))).toBe(false);
        expect((await client.send("Runtime.evaluate", { expression: "document.body.innerText" }, page)).error?.message).toBe("refused: bank.example");
        expect(browser.reached("Runtime.evaluate").filter((entry) => entry.connection === 1)).toEqual([]);
        expect(proxy.notes()).toEqual(["A page you held in the owner's browser went to bank.example, so it was taken out of your reach. refused: bank.example"]);
        expect(proxy.notes()).toEqual([]);
    });

    it("answers a call still waiting on it with the refusal, and drops the browser's late answer", async () => {
        const browser = await fakeBrowser();
        const repo = browser.addTarget("https://github.com/owner/repo");
        const { client } = await attach(browser, ["github.com"]);
        const page = sessionOf(client, repo);
        browser.holding.add("Runtime.evaluate");
        const waiting = client.send("Runtime.evaluate", { expression: "slow()" }, page);
        await until(() => browser.reached("Runtime.evaluate").some((entry) => entry.connection === 1));
        browser.navigate(repo, "https://mail.google.com/");
        expect((await waiting).error?.message).toBe("refused: mail.google.com");
    });

    it("keeps a page that goes to another page of an allowed site or to a blank one", async () => {
        const browser = await fakeBrowser();
        const repo = browser.addTarget("https://github.com/owner/repo");
        const { client } = await attach(browser, ["github.com"]);
        const page = sessionOf(client, repo);
        browser.navigate(repo, "https://gist.github.com/x");
        browser.navigate(repo, "about:blank");
        await until(() => client.events.filter((event) => event.method === "Page.frameNavigated").length === 2);
        expect(detachedSessions(client)).toEqual([]);
        expect((await client.send("Runtime.evaluate", { expression: "1" }, page)).error).toBeUndefined();
    });
});

describe("the owner changing their mind", () => {
    it("takes away pages of a site removed, offers pages of a site added, and a pause takes everything", async () => {
        const browser = await fakeBrowser();
        const repo = browser.addTarget("https://github.com/owner/repo");
        const mail = browser.addTarget("https://mail.google.com/mail/u/0");
        const { client, proxy, policy } = await attach(browser, ["github.com"]);
        const page = sessionOf(client, repo);

        policy.sites = ["google.com"];
        proxy.recheck();
        await until(() => detachedSessions(client).includes(page));
        await until(() => shown(client).has(mail));

        policy.paused = true;
        proxy.recheck();
        await until(() => detachedSessions(client).includes(sessionOf(client, mail)));
        expect((await client.send("Target.createTarget", { url: "about:blank" })).error?.message).toBe("paused by the owner");
        const listed = (await client.send("Target.getTargets")).result?.["targetInfos"];
        expect(listed).toEqual([]);
    });
});

describe("the marker on a page the agent holds", () => {
    it("is drawn through the proxy's own session in a world of its own, and erased when the agent lets go", async () => {
        const browser = await fakeBrowser();
        const repo = browser.addTarget("https://github.com/owner/repo");
        const { client } = await attach(browser, ["github.com"]);
        sessionOf(client, repo);
        // Connection 0 is the proxy's control line; the client's own socket is 1.
        await until(() => browser.reached("Runtime.evaluate").some((entry) => entry.connection === 0));
        const script = browser.reached("Page.addScriptToEvaluateOnNewDocument");
        expect(script.map((entry) => [entry.connection, entry.params["worldName"]])).toEqual([[0, "intentic-agent-marker"]]);
        expect(String(script[0]?.params["source"])).toContain(MARKER);
        expect(String(script[0]?.params["source"])).toContain(`attachShadow({ mode: "closed" })`);
        const drawn = browser.reached("Runtime.evaluate").filter((entry) => entry.connection === 0);
        expect(drawn.map((entry) => entry.params["contextId"])).toEqual([7]);
        const markerSession = drawn[0]?.sessionId;

        browser.navigate(repo, "https://bank.example/");
        await until(() => browser.reached("Target.detachFromTarget").some((entry) => entry.connection === 0 && entry.params["sessionId"] === markerSession));
        const erased = browser.reached("Runtime.evaluate").filter((entry) => entry.connection === 0);
        expect(String(erased.at(-1)?.params["expression"])).toContain(".remove()");
        // Nothing of the proxy's own session ever reached the client.
        expect(client.events.some((event) => JSON.stringify(event).includes(markerSession ?? "none"))).toBe(false);
    });
});
