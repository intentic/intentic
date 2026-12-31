import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { DatabaseSync } from "node:sqlite";
import { dirname, join } from "node:path";
import { repoRoot } from "@intentic/constants/node";
import type { Capability } from "@intentic/sandbox-contract/schemas/capabilities";
import { ensureDisplay, releaseDisplay } from "../../browser/cast/display.js";
import { browserDevice, browserFingerprint } from "../../browser/sessions/fingerprint.js";
import { launchOwnerBrowser, type OwnerBrowser } from "../../browser/sessions/owner-browser.js";
import {
    acquireProfileLock,
    hasSession,
    markConnected,
    passkeyPath,
    profileHolder,
    releaseProfileLock,
    sessionDir,
} from "../../browser/sessions/session-store.js";
import type { Services } from "../../composition.js";
import type { CopyKind } from "../kind.js";
import { carry, LISTING, removeEnds, type TestEnd } from "./app-kind.testing.js";
import { packingRoom } from "./app-kind.js";
import { BrowserBeforeSchema, browserKind } from "./browser-kind.js";
import { accountCards } from "./browsers/account-cards.js";
import { takeFromWindow } from "./browsers/profile-window.js";
import { keptAs } from "./kept.js";
import { removeSandboxes, sandboxAt } from "./kinds.testing.js";

afterEach(async () => {
    await removeEnds();
    await removeSandboxes();
});

const ME: Capability = { id: "me", kind: "identity", config: { email: "shop@example.com", password: "mail-pass", openAccounts: "off" } };
const REDDIT: Capability = { id: "reddit-shop", kind: "browser", config: { platform: "reddit", identity: "me", password: "reddit-pass" } };
const ALONE: Capability = { id: "x-shop", kind: "browser", config: { platform: "x" } };

interface End {
    readonly services: Services;
    readonly root: string;
    readonly end: TestEnd;
    readonly kind: CopyKind;
}

const endWith = async (...entries: readonly Capability[]): Promise<End> => {
    const sandbox = await sandboxAt();
    const services: Services = {
        ...sandbox.services,
        config: { ...sandbox.services.config, extensionsDir: join(repoRoot(import.meta.url), "_extensions") },
    };
    for (const entry of entries) {
        await services.capabilities.upsert(entry);
    }
    const end = { home: join(sandbox.dir, "home"), workspace: sandbox.work, history: join(sandbox.dir, "history") };
    const kind = browserKind({
        workspaceRoot: sandbox.work,
        packing: packingRoom(join(end.history, "copies/packing")),
        cards: accountCards(services),
        take: async (owner) => await takeFromWindow(sandbox.work, owner),
        kept: keptAs(services, BrowserBeforeSchema),
    });
    return { services, root: sandbox.work, end, kind };
};

const put = async (path: string, text: string): Promise<void> => {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, text);
};
const read = async (path: string): Promise<string | undefined> => await readFile(path, "utf8").catch(() => undefined);

// What a profile looks like on disk, with what is not worth carrying.
const profileAt = async ({ root }: End, owner: string, token: string): Promise<void> => {
    const dir = sessionDir(root, owner);
    await put(join(dir, "Local State"), "{}");
    await put(join(dir, "Default/Local Storage/leveldb/000003.log"), token);
    await put(join(dir, "Default/Cache/Cache_Data/f_1"), "cached");
    await put(join(dir, "Default/Service Worker/CacheStorage/x"), "cached");
    await put(join(dir, "WidevineCdm/4/lib.so"), "library");
};
const tokenOf = async ({ root }: End, owner: string): Promise<string | undefined> =>
    await read(join(sessionDir(root, owner), "Default/Local Storage/leveldb/000003.log"));

test("an identity goes with its accounts, passkeys, limits and the machine its sites know, and undoing takes all of it out", async () => {
    const [from, to] = [await endWith(ME, REDDIT), await endWith()];
    await profileAt(from, "me", "signed in");
    await put(passkeyPath(from.root, "me"), "keys");
    await markConnected(from.root, "me");
    await markConnected(from.root, "reddit-shop");
    await from.services.secretHostGuards.set({ subject: "reddit-shop", kind: "capability", guard: true, hosts: ["www.reddit.com"] });

    const items = await from.kind.list(LISTING);
    expect(items.map(({ id, label, detail, credentials }) => ({ id, label, detail, credentials }))).toEqual([
        { id: "browser:me", label: "shop@example.com", detail: "Reddit", credentials: true },
    ]);
    const { place } = await carry(from.kind, { kind: to.kind, end: to.end }, "browser:me");
    const placed = await place();
    await place();

    expect(placed.next).toBe(undefined);
    expect(await tokenOf(to, "me")).toBe("signed in");
    expect((await readdir(sessionDir(to.root, "me"))).toSorted()).toEqual(["Default", "Local State"]);
    expect((await readdir(join(sessionDir(to.root, "me"), "Default"))).toSorted()).toEqual(["Local Storage", "Service Worker"]);
    expect(await read(passkeyPath(to.root, "me"))).toBe("keys");
    expect(await to.services.capabilities.get("reddit-shop")).toEqual(REDDIT);
    expect((await to.services.secretHostGuards.list())[0]).toMatchObject({ subject: "reddit-shop", hosts: ["www.reddit.com"] });
    expect([await hasSession(to.root, "me"), await hasSession(to.root, "reddit-shop")]).toEqual([true, true]);
    expect(await read(join(to.root, ".agents/skills/reddit/SKILL.md"))).toContain("reddit-shop");
    expect(await browserDevice(to.root, "me")).toEqual(await browserDevice(from.root, "me"));
    expect((await to.kind.measure?.("browser:me", LISTING))?.fingerprint).toBe((await from.kind.measure?.("browser:me", LISTING))?.fingerprint ?? "");

    await to.kind.undo?.("browser:me", placed.undo);
    expect(await to.services.capabilities.list()).toEqual([]);
    expect(existsSync(sessionDir(to.root, "me"))).toBe(false);
    expect(await read(passkeyPath(to.root, "me"))).toBe(undefined);
    expect(await to.services.secretHostGuards.list()).toEqual([]);
});

test("over an account that is here, undoing brings its own profile and card back, and its password is kept nowhere in clear", async () => {
    const mine: Capability = { ...ALONE, config: { platform: "x", password: "mine-before" } };
    const [from, to] = [await endWith(ALONE), await endWith(mine)];
    await profileAt(from, "x-shop", "theirs");
    await profileAt(to, "x-shop", "mine");
    const machine = await browserDevice(to.root, "x-shop");
    const { place } = await carry(from.kind, { kind: to.kind, end: to.end }, "browser:x-shop");
    // Not picked as one that is here: it came since the person looked.
    await expect(place(undefined, false)).rejects.toThrow(/after you looked/u);
    expect(await tokenOf(to, "x-shop")).toBe("mine");
    const placed = await place();
    expect(await tokenOf(to, "x-shop")).toBe("theirs");
    expect(JSON.stringify(placed)).not.toContain("mine-before");
    for (const entry of await readdir(join(to.end.history, "copies"), { recursive: true, withFileTypes: true })) {
        expect(entry.isFile() ? await readFile(join(entry.parentPath, entry.name), "latin1") : "").not.toContain("mine-before");
    }
    await to.kind.undo?.("browser:x-shop", placed.undo);
    expect(await tokenOf(to, "x-shop")).toBe("mine");
    expect(await to.services.capabilities.get("x-shop")).toEqual(mine);
    expect(await browserDevice(to.root, "x-shop")).toEqual(machine);
});

test("one open in its owner's window here is not replaced", async () => {
    const [from, to] = [await endWith(ALONE), await endWith(ALONE)];
    await profileAt(from, "x-shop", "theirs");
    await profileAt(to, "x-shop", "mine");
    acquireProfileLock("x-shop");
    try {
        expect((await to.kind.list(LISTING))[0]?.held).toContain("open in a window");
        await expect((await carry(from.kind, { kind: to.kind, end: to.end }, "browser:x-shop")).place()).rejects.toThrow(/Close it/u);
        expect(await tokenOf(to, "x-shop")).toBe("mine");
    } finally {
        releaseProfileLock("x-shop");
    }
});

test("an account whose extension is not here is refused before anything is replaced", async () => {
    const [from, to] = [await endWith({ id: "shop", kind: "browser", config: { platform: "nowhere" } }), await endWith()];
    await profileAt(from, "shop", "theirs");
    await expect((await carry(from.kind, { kind: to.kind, end: to.end }, "browser:shop")).place()).rejects.toThrow(
        /extension that signs in to nowhere is not here/u,
    );
    expect(existsSync(sessionDir(to.root, "shop"))).toBe(false);
    expect(await to.services.capabilities.list()).toEqual([]);
});

test("a site that knows one browser by its keys stays signed in there, and says so", async () => {
    const [from, to] = [await endWith(ALONE), await endWith()];
    await profileAt(from, "x-shop", "theirs");
    const store = "Default/IndexedDB/https_web.whatsapp.com_0.indexeddb.leveldb/000003.log";
    await put(join(sessionDir(from.root, "x-shop"), store), "device keys");
    expect((await from.kind.list(LISTING))[0]?.detail).toContain("WhatsApp Web stays signed in");
    const placed = await (await carry(from.kind, { kind: to.kind, end: to.end }, "browser:x-shop")).place();
    expect(placed.next).toMatchObject({ kind: "sign-in", note: expect.stringContaining("from your phone") });
    expect(existsSync(join(sessionDir(to.root, "x-shop"), store))).toBe(false);
});

// --- Real Chromium ---

const playwright = await import("playwright").catch(() => undefined);
const installed = playwright !== undefined && existsSync(playwright.chromium.executablePath()) && existsSync("/usr/bin/Xvfb");
const DISPLAY = `copy-browser-test-${String(process.pid)}`;
let server: Server;
let origin: string;

beforeAll(async () => {
    server = createServer((request, response) => {
        if (request.url === "/sign-in") {
            response.setHeader("set-cookie", "session=signed-in; Max-Age=86400; HttpOnly; Path=/");
        }
        response.setHeader("content-type", "text/html");
        response.end(`<title>shop</title><p id=who>${request.headers.cookie ?? "nobody"}</p>`);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    origin = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
});
afterAll(() => {
    server.close();
    releaseDisplay(DISPLAY);
});

const open = async (root: string, owner: string): Promise<OwnerBrowser> => {
    if (playwright === undefined) {
        throw new Error("unreachable: guarded by skipIf");
    }
    return await launchOwnerBrowser(playwright, {
        executablePath: playwright.chromium.executablePath(),
        userDataDir: sessionDir(root, owner),
        display: (await ensureDisplay(DISPLAY)).name,
        fingerprint: await browserFingerprint(root, owner),
        windowArgs: [],
    });
};

/** What the session cookie on disk is encrypted with; undefined when it was never written there. */
const cookieKeyAt = (root: string): unknown => {
    const cookies = new DatabaseSync(join(sessionDir(root, "_own"), "Default/Cookies"), { readOnly: true });
    try {
        return cookies.prepare("SELECT CAST(substr(encrypted_value, 1, 3) AS TEXT) AS key FROM cookies WHERE name = 'session'").get()?.["key"];
    } finally {
        cookies.close();
    }
};

/** Signs in at `root` until the cookie is on disk: on a machine this busy Chromium can be ended before it writes it. */
const signIn = async (root: string, tries = 3): Promise<void> => {
    const browser = await open(root, "_own");
    const page = browser.context.pages()[0] ?? (await browser.context.newPage());
    await page.goto(`${origin}/sign-in`);
    await page.evaluate(() => localStorage.setItem("token", "kept"));
    await browser.close();
    if (cookieKeyAt(root) === undefined && tries > 1) {
        await signIn(root, tries - 1);
    }
};

test.skipIf(!installed)(
    "a real Chromium, copied while it runs, is signed in at the other end, where the one that was open is closed first",
    async () => {
        const [from, to] = [await endWith(), await endWith()];
        await signIn(from.root);

        const running = await open(from.root, "_own");
        const other = await open(to.root, "_own");
        try {
            const item = (await from.kind.list(LISTING))[0];
            expect(item).toMatchObject({ id: "browser:_own", label: "Your browser" });
            const { packed, place } = await carry(from.kind, { kind: to.kind, end: to.end }, "browser:_own");
            expect(packed.trees[0]?.from).toContain("copies/packing");
            await place();
            expect(await profileHolder(sessionDir(to.root, "_own"))).toBe(undefined);
            expect(await profileHolder(sessionDir(from.root, "_own"))).toBeGreaterThan(0);
        } finally {
            await other.close();
            await running.close();
        }

        // The fixed key's mark: what a sandbox without a keyring encrypts with, and any other can read.
        expect(cookieKeyAt(to.root)).toBe("v10");
        const second = await open(to.root, "_own");
        try {
            const there = second.context.pages()[0] ?? (await second.context.newPage());
            await there.goto(`${origin}/`);
            expect(await there.textContent("#who")).toContain("session=signed-in");
            expect(await there.evaluate(() => localStorage.getItem("token"))).toBe("kept");
        } finally {
            await second.close();
        }
    },
    120_000,
);
