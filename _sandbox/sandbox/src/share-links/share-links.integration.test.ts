import { mkdir, mkdtemp, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AuditEvent } from "@intentic/sandbox-contract/schemas/audit";
import { SharePayloadSchema, type TranscriptRow } from "@intentic/sandbox-contract/events/transcript";
import type { ShareLink, ShareLinkCreate } from "@intentic/sandbox-contract/schemas/share-link";
import { STATE_DIR } from "@intentic/constants";
import { call } from "@orpc/server";
import { unstubbed } from "@intentic/testing";
import { Hono } from "hono";
import { type AppEnv, contextAs, type OrpcContext } from "../app-env.js";
import { auditRequests } from "../audit/audit-http.js";
import type { OutwardAsk } from "../guard/outbound-guard.js";
import { privacySliceFake } from "../privacy/privacy-slice.testing.js";
import { sandboxKeeper } from "./sandbox-keeper.js";
import { createShareLinksService, type ShareLinksService } from "./share-links-service.js";
import { type SnapshotDeps, takeSnapshot } from "./share-links-snapshot.js";
import { createShareLinksRoutes, type ShareLinksRoutesDeps } from "./share-links.routes.js";
import { fakePlatform, memoryShareLinkStore, openLink } from "./share-links.testing.js";
import { personActor, toolActor } from "../auth/actor.js";

// Shared links end to end against a real workspace on disk and a platform held in memory: what is shared is taken,
// sealed, uploaded, committed and opened again with nothing but the link (and a password), as a recipient would.

const rows: TranscriptRow[] = [
    { role: "user", text: "show me the chart" },
    { role: "assistant", text: "Here it is.", tools: [{ id: "t1", name: "Shot", category: "read", status: "completed", content: [{ type: "image", path: "shots/chart.png" }] }] },
];

// A sandbox with no address of its own: every link here is the platform's (sandbox-keeper.integration.test.ts has its own).
const nowhere = () => sandboxKeeper({ historyRoot: join(tmpdir(), "share-links-none"), origin: undefined });

const setup = async () => {
    const root = await mkdtemp(join(tmpdir(), "share-links-"));
    const platform = fakePlatform();
    const store = memoryShareLinkStore();
    const { privacyShield } = privacySliceFake({ policy: { mode: "off" } });
    const deps: SnapshotDeps = {
        workspaceRoot: root,
        agents: unstubbed<SnapshotDeps["agents"]>("agents", { entry: (id) => (id === "c1" ? unstubbed("agent", {}) : undefined) }),
        transcripts: unstubbed<SnapshotDeps["transcripts"]>("transcripts", { read: async () => rows }),
        privacyShield,
    };
    let now = 1_000_000;
    const links = createShareLinksService({ store, keepers: { platform, sandbox: nowhere() }, snapshot: (source, title, at) => takeSnapshot(deps, source, title, at), now: () => (now += 1000) });
    return { root, platform, store, links };
};

const fileShare = (path: string, extra: Partial<ShareLinkCreate> = {}): ShareLinkCreate => ({
    source: { kind: "file", path },
    title: "Report",
    access: { kind: "link" },
    expiry: "30d",
    notify: false,
    ...extra,
});

const text = (bytes: Uint8Array | undefined): string | undefined => (bytes === undefined ? undefined : Buffer.from(bytes).toString("utf8"));

test("a file is sealed, uploaded and opens again with nothing but its link", async () => {
    const { root, platform, links } = await setup();
    await writeFile(join(root, "report.md"), "# Q3\n");
    const link = await links.create(fileShare("report.md", { expiry: "7d" }));
    expect(link.state).toBe("live");
    expect(link.url.startsWith(`https://share.example/s/${link.id}#`)).toBe(true);
    expect(link.files).toBe(1);
    expect(link.expiresAt).not.toBeNull();
    const opened = await openLink(platform, link.url);
    expect(opened?.manifest).toMatchObject({ suite: "ishare/1", version: 1, kind: "file", title: "Report", entry: "report.md" });
    expect(text(opened?.files.get("report.md"))).toBe("# Q3\n");
    // Ciphertext only: the platform's bytes are not the file's.
    expect([...platform.blobs.values()].some((bytes) => Buffer.from(bytes).includes("# Q3"))).toBe(false);
    // A large file streams through in many chunks and opens whole.
    const big = Buffer.alloc(300_000, 7);
    await writeFile(join(root, "big.bin"), big);
    const large = await links.create(fileShare("big.bin"));
    expect(Buffer.from((await openLink(platform, large.url))?.files.get("big.bin") ?? []).equals(big)).toBe(true);
});

test("the first bytes sealed still have to pass the credential check after the listing", async () => {
    const { root, platform, store } = await setup();
    const changed = `https://share.example/s/${"a".repeat(22)}#${"b".repeat(43)}`;
    const real = join(root, "message.txt");
    await writeFile(real, "a".repeat(changed.length));
    const links = createShareLinksService({
        store,
        keepers: { platform, sandbox: nowhere() },
        snapshot: async () => {
            await writeFile(real, changed);
            return { kind: "file", entry: "message.txt", files: [{ from: "disk", path: "message.txt", real, type: "text/plain", size: changed.length }] };
        },
    });
    const result = await links.create(fileShare("message.txt"));
    expect(result.state).toBe("failed");
    expect(result.error).toContain("credential");
    expect(platform.blobs.size).toBe(0);
});

test("a folder with a path too long for the viewer is refused before upload", async () => {
    const { root, platform, links } = await setup();
    const dir = join(root, "tree", ...Array.from({ length: 6 }, () => "n".repeat(180)));
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "note.txt"), "hello");
    await expect(links.create({ ...fileShare("tree"), source: { kind: "folder", path: "tree" } })).rejects.toThrow("path too long");
    expect(platform.shares.size).toBe(0);
});

test("a folder shares what it holds, less what is ignored, hidden, credential-shaped or linked out", async () => {
    const { root, platform, links } = await setup();
    const site = join(root, "site");
    await mkdir(join(site, "assets"), { recursive: true });
    await mkdir(join(site, "node_modules", "x"), { recursive: true });
    await mkdir(join(root, "elsewhere"), { recursive: true });
    await writeFile(join(site, "index.html"), "<h1>hi</h1>");
    await writeFile(join(site, "assets", "app.js"), "console.log(1)");
    await writeFile(join(site, "node_modules", "x", "index.js"), "x");
    await writeFile(join(site, ".env"), "TOKEN=1");
    await writeFile(join(site, "id_rsa"), "key");
    await writeFile(join(site, "notes.txt"), "-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjE=\n-----END OPENSSH PRIVATE KEY-----\n");
    await writeFile(join(site, ".gitignore"), "build.log\n");
    await writeFile(join(site, "build.log"), "noise");
    await writeFile(join(root, ".gitignore"), "/site/parent-ignored.txt\n");
    await writeFile(join(site, "parent-ignored.txt"), "not tracked");
    for (const [index, target] of [".env", "id_rsa", "notes.txt", "build.log", "parent-ignored.txt", "node_modules/x/index.js"].entries()) {
        await symlink(target, join(site, `picture-${index}.png`));
    }
    await writeFile(join(root, "elsewhere", "secret.txt"), "outside");
    await symlink(join(root, "elsewhere", "secret.txt"), join(site, "out.txt"));
    await symlink(join(site, "assets", "app.js"), join(site, "same.js"));
    const link = await links.create({ ...fileShare("site"), source: { kind: "folder", path: "site" } });
    const opened = await openLink(platform, link.url);
    expect(opened?.manifest.entry).toBe("index.html");
    expect([...(opened?.files.keys() ?? [])].toSorted()).toEqual(["assets/app.js", "index.html", "same.js"]);
    expect(opened?.manifest.files.find((file) => file.path === "index.html")?.type).toBe("text/html; charset=utf-8");
});

test("a folder ignored as a whole is shared when it is the one picked, less what else is ignored in it", async () => {
    const { root, platform, links } = await setup();
    const records = `${STATE_DIR}/records/artifacts/demo`;
    // One rule for each way a project says it: from the root, by a glob, from the project itself, for everything inside.
    await writeFile(join(root, ".gitignore"), `/${STATE_DIR}/\n**/dist\n*.log\n`);
    await mkdir(join(root, "app"));
    await writeFile(join(root, "app", ".gitignore"), "/out/*\n/build/\nkeys.json\n");
    for (const folder of ["app/dist", "app/out", "app/build", records]) {
        await mkdir(join(root, folder, "assets"), { recursive: true });
        await writeFile(join(root, folder, "index.html"), "<h1>built</h1>");
        await writeFile(join(root, folder, "assets", "app.js"), "1");
        await writeFile(join(root, folder, "assets", "debug.log"), "noise");
        const link = await links.create({ ...fileShare(folder), source: { kind: "folder", path: folder } });
        expect([...((await openLink(platform, link.url))?.files.keys() ?? [])]).toEqual(["assets/app.js", "index.html"]);
    }
    await writeFile(join(root, "app", "out", "keys.json"), "{}");
    const again = await links.create({ ...fileShare("out"), source: { kind: "folder", path: "app/out" } });
    expect([...((await openLink(platform, again.url))?.files.keys() ?? [])]).toEqual(["assets/app.js", "index.html"]);
    // Nothing in it but what is ignored for itself is still nothing to share.
    await mkdir(join(root, "logs"));
    await writeFile(join(root, "logs", "run.log"), "noise");
    await expect(links.create({ ...fileShare("logs"), source: { kind: "folder", path: "logs" } })).rejects.toThrow("holds no file that can be shared");
});

test("a conversation shares as conversation.json with its pictures beside it", async () => {
    const { root, platform, links } = await setup();
    await mkdir(join(root, "shots"), { recursive: true });
    await writeFile(join(root, "shots", "chart.png"), "PNG-BYTES");
    const link = await links.create({ ...fileShare("x"), title: "Chat", source: { kind: "conversation", conversationId: "c1", detail: "everything" } });
    const opened = await openLink(platform, link.url);
    expect(opened?.manifest).toMatchObject({ kind: "conversation", entry: "conversation.json" });
    const payload = SharePayloadSchema.parse(JSON.parse(text(opened?.files.get("conversation.json")) ?? "{}"));
    expect(payload.title).toBe("Chat");
    expect(payload.messages.map((row) => row.text)).toEqual(["show me the chart", "Here it is."]);
    expect(text(opened?.files.get("files/1-chart.png"))).toBe("PNG-BYTES");
    await expect(links.create({ ...fileShare("x"), source: { kind: "conversation", conversationId: "nope", detail: "messages" } })).rejects.toThrow("unknown conversation");
});

test("a password share opens only with its password, and changing or dropping it re-keys the shared copy behind the same link", async () => {
    const { root, platform, store, links } = await setup();
    await writeFile(join(root, "plan.txt"), "v1");
    const link = await links.create(fileShare("plan.txt", { access: { kind: "password", password: "hunter22" } }));
    expect(link.access).toEqual({ kind: "password" });
    expect(await openLink(platform, link.url)).toBeUndefined();
    expect(text((await openLink(platform, link.url, "hunter22"))?.files.get("plan.txt"))).toBe("v1");
    const firstMaster = store.raw()[0]?.masterKey;
    expect(firstMaster).toEqual(expect.any(String));

    // An edit made since sharing stays unpublished through a password change: only the manifest is sealed again.
    await writeFile(join(root, "plan.txt"), "v1, edited after sharing");
    const uploads = platform.uploads.length;
    const changed = await links.settings({ id: link.id, access: { kind: "password", password: "correct horse" } });
    expect(changed.url).toBe(link.url);
    expect(platform.uploads.slice(uploads)).toEqual(["manifest-2"]);
    expect(platform.commits.at(-1)).toMatchObject({ version: 2, blobs: ["f1-0", "manifest-2"], access: { kind: "password" } });
    expect(await openLink(platform, link.url, "hunter22")).toBeUndefined();
    expect(text((await openLink(platform, link.url, "correct horse"))?.files.get("plan.txt"))).toBe("v1");
    expect(store.raw()[0]?.masterKey).not.toBe(firstMaster);

    // Update re-seals with the kept master: no password needed.
    await writeFile(join(root, "plan.txt"), "v2");
    await links.update(link.id);
    expect(text((await openLink(platform, link.url, "correct horse"))?.files.get("plan.txt"))).toBe("v2");

    await links.settings({ id: link.id, access: { kind: "link" } });
    expect(store.raw()[0]?.masterKey).toBeUndefined();
    expect(text((await openLink(platform, link.url))?.files.get("plan.txt"))).toBe("v2");
    // No password is ever kept.
    expect(JSON.stringify(store.raw())).not.toContain("hunter22");
    expect(JSON.stringify(store.raw())).not.toContain("correct horse");
});

test("a failed password upload cannot extend the old link and a lost commit response cannot lose the new key", async () => {
    const { root, platform, links, store } = await setup();
    await writeFile(join(root, "plan.txt"), "v1");
    const link = await links.create(fileShare("plan.txt"));
    const access = { kind: "password", password: "my new password" } as const;
    platform.failBlob = "manifest-2";
    await expect(links.settings({ id: link.id, access, expiry: "never" })).rejects.toThrow("socket hang up");
    expect(platform.shares.get(link.id)?.expiresAt).toBe(link.expiresAt);
    platform.loseCommitAnswer = true;
    await expect(links.settings({ id: link.id, access })).rejects.toThrow("lost commit response");
    expect(JSON.stringify(store.raw())).not.toContain(access.password);
    await writeFile(join(root, "plan.txt"), "v2");
    expect((await links.update(link.id)).access.kind).toBe("password");
    expect(text((await openLink(platform, link.url, access.password))?.files.get("plan.txt"))).toBe("v2");
    expect(store.raw()[0]?.pending).toBeUndefined();
});

test("a title change re-seals the manifest alone; who may open it and when it expires go through the platform's settings", async () => {
    const { root, platform, links } = await setup();
    await writeFile(join(root, "a.txt"), "a");
    const link = await links.create(fileShare("a.txt", { notify: true }));
    expect(platform.shares.get(link.id)?.notifyLabel).toBe("Report");
    const uploads = platform.uploads.length;
    const renamed = await links.settings({ id: link.id, title: "Renamed", expiry: "never", access: { kind: "invite", emails: ["Bo@Example.com"] } });
    expect(renamed).toMatchObject({ title: "Renamed", expiresAt: null, access: { kind: "invite", emails: ["bo@example.com"] } });
    expect(platform.uploads.slice(uploads)).toEqual(["manifest-2"]);
    expect(platform.commits.at(-1)).toMatchObject({ version: 2, blobs: ["f1-0", "manifest-2"] });
    expect(platform.shares.get(link.id)).toMatchObject({ notifyLabel: "Renamed", expiresAt: null, access: { kind: "invite", emails: ["bo@example.com"] } });
    const opened = await openLink(platform, link.url);
    expect(opened?.manifest.title).toBe("Renamed");
    expect(text(opened?.files.get("a.txt"))).toBe("a");
});

test("a copy past the platform's limits is refused before anything is made there, naming the limit", async () => {
    const { root, platform, links } = await setup();
    await writeFile(join(root, "big.bin"), Buffer.alloc(4096));
    platform.limits = { ...platform.limits, fileMaxBytes: 1024 };
    await expect(links.create(fileShare("big.bin"))).rejects.toThrow("a shared file may be at most");
    platform.limits = { ...platform.limits, fileMaxBytes: 2 ** 20, shareMaxBytes: 2048 };
    await expect(links.create(fileShare("big.bin"))).rejects.toThrow("a shared link may hold at most");
    platform.limits = { ...platform.limits, shareMaxBytes: 2 ** 20, accountMaxBytes: 10_000, usedBytes: 9_000 };
    await expect(links.create(fileShare("big.bin"))).rejects.toThrow("the shared links it would join already hold");
    expect(platform.shares.size).toBe(0);
});

test("a path outside the workspace, through a link out of it, or in the vault is refused; the agent's records are not", async () => {
    const { root, links } = await setup();
    const outside = await mkdtemp(join(tmpdir(), "share-links-outside-"));
    await writeFile(join(outside, "secret.txt"), "nope");
    await symlink(outside, join(root, "linked"));
    const vault = join(root, STATE_DIR, "secrets", "auth");
    await mkdir(vault, { recursive: true });
    await writeFile(join(vault, "token.txt"), "VAULT");
    for (const path of ["../secret.txt", "linked/secret.txt", `${STATE_DIR}/secrets/auth/token.txt`]) {
        await expect(links.create(fileShare(path))).rejects.toThrow("cannot be shared");
    }
    await expect(links.create(fileShare("missing.txt"))).rejects.toThrow("does not exist");
    const records = join(root, STATE_DIR, "records", "artifacts");
    await mkdir(records, { recursive: true });
    await writeFile(join(records, "shot.png"), "SHOT");
    expect((await links.create(fileShare(`${STATE_DIR}/records/artifacts/shot.png`))).state).toBe("live");
});

test("a hidden parent or a redirected artifacts directory cannot smuggle files into a link", async () => {
    const { root, links } = await setup();
    await mkdir(join(root, ".hidden"));
    await writeFile(join(root, ".hidden", "a.txt"), "private");
    await symlink(".hidden", join(root, "visible"));
    await expect(links.create(fileShare("visible/a.txt"))).rejects.toThrow("cannot be shared");
    await expect(links.create(fileShare("visible", { source: { kind: "folder", path: "visible" } }))).rejects.toThrow("cannot be shared");
    const vault = join(root, STATE_DIR, "secrets", "auth");
    await mkdir(vault, { recursive: true });
    await writeFile(join(vault, "a.txt"), "private");
    await mkdir(join(root, STATE_DIR, "records"));
    await symlink(vault, join(root, STATE_DIR, "records", "artifacts"));
    await expect(links.create(fileShare(`${STATE_DIR}/records/artifacts/a.txt`))).rejects.toThrow("cannot be shared");
});

test("the list says whether links can be made, and keeps the last counts while the platform cannot be reached", async () => {
    const { root, platform, links } = await setup();
    await writeFile(join(root, "a.txt"), "a");
    const link = await links.create(fileShare("a.txt"));
    const live = platform.shares.get(link.id);
    if (live !== undefined) {
        live.views = 3;
    }
    expect(await links.list()).toMatchObject({ available: true, usage: { fileMaxBytes: 100 * 2 ** 20 }, links: [{ id: link.id, views: 3, state: "live" }] });
    platform.mode = "unreachable";
    expect(await links.list()).toMatchObject({ available: false, unavailable: "unreachable", links: [{ id: link.id, views: 3 }] });
    await expect(links.create(fileShare("a.txt"))).rejects.toThrow("could not be reached");
    platform.mode = "not-offered";
    expect(await links.list()).toMatchObject({ available: false, unavailable: "not-offered" });
    platform.isRegistered = false;
    expect(await links.list()).toMatchObject({ available: false, unavailable: "no-platform", links: [{ id: link.id }] });
    await expect(links.remove(link.id)).rejects.toThrow("not registered");
    expect(await links.get(link.id)).toMatchObject({ id: link.id });
});

test("a failed upload leaves the link failed with a sentence, and Update tries again under a fresh version", async () => {
    const { root, platform, links } = await setup();
    await writeFile(join(root, "a.txt"), "a");
    platform.failBlob = "f1-0";
    const failed = await links.create(fileShare("a.txt"));
    expect(failed).toMatchObject({ state: "failed", error: "the platform could not be reached (socket hang up)" });
    const retried = await links.update(failed.id);
    expect(retried.state).toBe("live");
    expect(retried.error).toBeUndefined();
    expect(platform.commits.at(-1)?.version).toBe(2);
    expect(text((await openLink(platform, retried.url))?.files.get("a.txt"))).toBe("a");
    await links.remove(failed.id);
    expect(platform.shares.has(failed.id)).toBe(false);
    expect((await links.list()).links).toEqual([]);
});

/* The routes: an agent's link goes through the owner's guardrail; nothing secret reaches the list or the audit. */

const routesWith = (links: ShareLinksService, verdict: { allow: true } | { allow: false; reason: string }, asks: OutwardAsk[]) => {
    const services = unstubbed<ShareLinksRoutesDeps>("services", {
        agents: unstubbed("agents", { entry: () => undefined }),
        outwardGate: {
            check: async (ask) => {
                asks.push(ask);
                return verdict;
            },
        },
        activity: unstubbed("activity", { append: async () => undefined }),
        logger: unstubbed("logger", {}),
    });
    return createShareLinksRoutes(services, links);
};

const ann = personActor({ email: "ann@example.com", tier: "owner", methods: ["google"] });
const person = contextAs(ann, { headers: new Headers(), method: "POST", url: "/share-links" });
const agent: OrpcContext = { headers: new Headers({ "x-intentic-agent": "token" }), method: "POST", url: "/share-links", actor: toolActor("agent") };

test("a program's link asks the owner's guardrail for outward actions; a person's press does not", async () => {
    const { root, links, platform } = await setup();
    await writeFile(join(root, "a.txt"), "a");
    const asks: OutwardAsk[] = [];
    const refusing = routesWith(links, { allow: false, reason: "queued for the owner: nothing was published" }, asks);
    await expect(call(refusing.create, fileShare("a.txt"), { context: agent })).rejects.toThrow("queued for the owner");
    expect(asks.map((ask) => `${ask.provider}.${ask.type}`)).toEqual(["share-links.link.create"]);
    await expect(call(refusing.create, fileShare("a.txt", { notify: true }), { context: agent })).rejects.toThrow("queued for the owner");
    expect(asks[1]?.call).not.toEqual(asks[0]?.call);
    expect(platform.shares.size).toBe(0);
    const made = await call(refusing.create, fileShare("a.txt"), { context: person });
    expect(made.state).toBe("live");
    expect(asks).toHaveLength(2);
    await expect(call(refusing.update, { id: made.id }, { context: agent })).rejects.toThrow("queued for the owner");
    expect(asks.at(-1)?.type).toBe("link.update");
    const allowing = routesWith(links, { allow: true }, asks);
    expect((await call(allowing.create, fileShare("a.txt"), { context: agent })).state).toBe("live");
});

test("no key reaches the list beyond the link itself, nor the audit at all", async () => {
    const { root, links, store } = await setup();
    await writeFile(join(root, "a.txt"), "a");
    const routes = routesWith(links, { allow: true }, []);
    const recorded: AuditEvent[] = [];
    const app = new Hono<AppEnv>();
    app.use("*", auditRequests({ record: (event) => recorded.push(event), recordsReads: () => false }));
    app.use("*", async (c, next) => {
        c.set("actor", ann);
        await next();
    });
    app.post("/share-links", async (c) => c.json(await call(routes.create, await c.req.json(), { context: person })));
    const answer = await app.request("/share-links", { method: "POST", body: JSON.stringify(fileShare("a.txt", { access: { kind: "password", password: "pw-1234" }, title: "Payroll" })) });
    // SAFETY: the route answered create's output, a ShareLink, as JSON.
    const made = (await answer.json()) as ShareLink;
    const stored = store.raw()[0];
    expect(stored?.masterKey).toEqual(expect.any(String));
    const secrets = [stored?.secret ?? "?", stored?.masterKey ?? "?", "pw-1234"];
    const listed = await call(routes.list, undefined, { context: person });
    const withoutUrls = JSON.stringify(listed.links.map(({ url: _url, ...rest }) => rest));
    for (const secret of secrets) {
        expect(withoutUrls).not.toContain(secret);
    }
    expect(recorded).toMatchObject([{ action: "share.link.create", target: made.id, details: { source: "file", access: "password", expiry: "30d" } }]);
    const audited = JSON.stringify(recorded);
    for (const secret of [...secrets, made.url, "Payroll"]) {
        expect(audited).not.toContain(secret);
    }
});
