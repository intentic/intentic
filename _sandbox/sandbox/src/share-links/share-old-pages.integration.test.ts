import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SharePayloadSchema, type SharePayload } from "@intentic/sandbox-contract/events/transcript";
import { createPublicHandler } from "../public/public-serve.js";
import { sandboxKeeper } from "./sandbox-keeper.js";
import { createShareLinksService } from "./share-links-service.js";
import { SnapshotRefusal } from "./share-links-snapshot.js";
import { fakePlatform, memoryShareLinkStore, openHere, type Opened } from "./share-links.testing.js";
import { movedPages, oldPages } from "./share-old-pages.js";

// A conversation shared before every shared conversation was a link: the page builds before 1.470.0 wrote, and the row
// they kept of it, become a link of this sandbox's. Its address keeps opening what was shared; the disk an older build
// would find after a rollback stays as it was until the link is stopped.

const HERE = "https://public-abc-0123456789ab.sbx.example";
const ID = "login-redirect-fix-3f9c0a1b2c3d4e5f";

const payload: SharePayload = {
    title: "Login </script> fix",
    sharedAt: 5000,
    detail: "everything",
    messages: [
        { role: "user", text: "fix <it>" },
        { role: "assistant", text: "Fixed.", tools: [{ id: "t1", name: "Shot", category: "read", status: "completed", content: [{ type: "image", path: "files/1-after.png" }] }] },
    ],
};
const row = { id: ID, conversationId: "c1", title: payload.title, detail: "everything" as const, sharedAt: 5000, messages: 2, turns: ["u1"] };

// The page as the builds that made it wrote it: every `<` of its payload escaped, its pictures beside it.
const page = (shared: SharePayload): string =>
    `<!doctype html><html><head><title>t</title>\n<script id="intentic-conversation" type="application/json">${JSON.stringify(shared).replaceAll("<", "\\u003c")}</script></head><body></body></html>`;

const servers: http.Server[] = [];
afterAll(async () => {
    await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))));
});

const setup = async (origin: string | null = HERE) => {
    const root = await mkdtemp(join(tmpdir(), "old-pages-"));
    const historyRoot = await mkdtemp(join(tmpdir(), "old-pages-history-"));
    const pages = join(root, "public", "conversations");
    await mkdir(join(pages, ID, "files"), { recursive: true });
    await mkdir(join(pages, "_viewer"));
    await writeFile(join(pages, ID, "index.html"), page(payload));
    await writeFile(join(pages, ID, "files", "1-after.png"), "PNG-BYTES");
    const keepRows = (rows: readonly object[]) => writeFile(join(historyRoot, "shares.json"), JSON.stringify({ shares: rows }));
    await keepRows([row, { ...row, id: "deleted-by-hand-00" }]);
    const store = memoryShareLinkStore();
    const keeper = sandboxKeeper({ historyRoot, origin: origin ?? undefined });
    const platform = fakePlatform();
    platform.isRegistered = false;
    const links = createShareLinksService({
        store,
        keepers: { platform, sandbox: keeper },
        // The conversation is long gone: what the page held is all there is to share.
        snapshot: async () => {
            throw new SnapshotRefusal("unknown conversation", true);
        },
        pages: oldPages(historyRoot, root),
    });
    const server = http.createServer((request, response) => void createPublicHandler(join(root, "public"), movedPages(store))(request, response));
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    // The address already sent, as a browser asks for it.
    const ask = (path: string) => fetch(`http://127.0.0.1:${String((server.address() as AddressInfo).port)}${path}`, { redirect: "manual" });
    return { root, historyRoot, pages, keepRows, store, keeper, links, ask };
};

const words = (opened: Opened | string): string[] =>
    typeof opened === "string" ? [opened] : SharePayloadSchema.parse(JSON.parse(Buffer.from(opened.files.get("conversation.json") ?? []).toString("utf8"))).messages.map((message) => message.text);

test("a page already sent is listed as a link, and its address opens there what was shared", async () => {
    const { links, keeper, ask, pages, historyRoot } = await setup();
    expect((await ask(`/conversations/${ID}/`)).status).toBe(200);
    const before = await readFile(join(historyRoot, "shares.json"), "utf8");
    const listed = (await links.list()).links;
    expect(listed).toMatchObject([
        { title: payload.title, keptBy: "sandbox", state: "live", access: { kind: "link" }, expiresAt: null, createdAt: 5000, updatedAt: 5000, files: 2, source: { kind: "conversation", conversationId: "c1", turns: ["u1"] } },
    ]);
    for (const path of [`/conversations/${ID}/`, `/conversations/${ID}`, `/conversations/${ID}/index.html?x=1`, `/%63onversations/${ID}/files/1-after.png`, `//conversations/${ID}/`]) {
        const answer = await ask(path);
        expect([answer.status, answer.headers.get("location")]).toEqual([302, listed[0]?.url ?? ""]);
    }
    const opened = await openHere(keeper, listed[0]?.url ?? "");
    expect(words(opened)).toEqual(["fix <it>", "Fixed."]);
    expect(typeof opened === "string" ? opened : Buffer.from(opened.files.get("files/1-after.png") ?? []).toString("utf8")).toBe("PNG-BYTES");
    // Once: the next list finds it, and what an older build reads is as it left it.
    expect((await links.list()).links.map((link) => link.id)).toEqual([listed[0]?.id ?? ""]);
    expect(await readFile(join(historyRoot, "shares.json"), "utf8")).toBe(before);
    expect(existsSync(join(pages, ID, "index.html"))).toBe(true);
});

test("given a password, the address already sent asks for it too", async () => {
    const { links, keeper, ask } = await setup();
    const [link] = (await links.list()).links;
    await links.settings({ id: link?.id ?? "", access: { kind: "password", password: "hunter22" } });
    const led = (await ask(`/conversations/${ID}/`)).headers.get("location") ?? "";
    expect(words(await openHere(keeper, led, "guess"))).toEqual(["wrong-password"]);
    expect(words(await openHere(keeper, led, "hunter22"))).toEqual(["fix <it>", "Fixed."]);
});

test("stopped, it takes the page with it, and the outbox once nothing else is in it", async () => {
    const { links, keeper, ask, root, pages } = await setup();
    const [link] = (await links.list()).links;
    await writeFile(join(root, "public", "report.pdf"), "PDF");
    await links.remove(link?.id ?? "");
    expect((await ask(`/conversations/${ID}/`)).status).toBe(404);
    expect(await openHere(keeper, link?.url ?? "")).toBe("removed");
    expect([existsSync(pages), existsSync(join(root, "public", "report.pdf"))]).toEqual([false, true]);
    expect((await links.list()).links).toEqual([]);
    const alone = await setup();
    await alone.links.remove((await alone.links.list()).links[0]?.id ?? "");
    expect(existsSync(join(alone.root, "public"))).toBe(false);
});

test("what an older build did to the page after a rollback is taken up again: refreshed, or withdrawn", async () => {
    const { links, keeper, keepRows, pages } = await setup();
    const [link] = (await links.list()).links;
    await writeFile(join(pages, ID, "index.html"), page({ ...payload, sharedAt: 9000, messages: [{ role: "user", text: "said later" }] }));
    await keepRows([{ ...row, sharedAt: 9000 }]);
    expect((await links.list()).links).toMatchObject([{ id: link?.id, url: link?.url, updatedAt: 9000 }]);
    expect(words(await openHere(keeper, link?.url ?? ""))).toEqual(["said later"]);
    await rm(join(pages, ID), { recursive: true });
    expect((await links.list()).links).toEqual([]);
    expect(await openHere(keeper, link?.url ?? "")).toBe("removed");
});

test("a page that cannot be read keeps opening where it is, is listed with why, and can be withdrawn", async () => {
    const { links, ask, pages } = await setup();
    await writeFile(join(pages, ID, "index.html"), "<p>somebody edited this</p>");
    const [link] = (await links.list()).links;
    expect(link).toMatchObject({ state: "failed", error: expect.stringContaining("could not be read") });
    expect(await (await ask(`/conversations/${ID}/`)).text()).toBe("<p>somebody edited this</p>");
    await links.remove(link?.id ?? "");
    expect((await ask(`/conversations/${ID}/`)).status).toBe(404);
});

test("a sandbox with no address leaves the pages for when it has one", async () => {
    const { links, pages } = await setup(null);
    expect((await links.list()).links).toEqual([]);
    expect(existsSync(join(pages, ID, "index.html"))).toBe(true);
});
