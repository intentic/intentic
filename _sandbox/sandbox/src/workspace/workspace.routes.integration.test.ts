import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { gzipSync } from "node:zlib";
import sharp from "sharp";
import { pack } from "tar-stream";
import { STATE_DIR, WORKSPACE_ROOT } from "@intentic/constants";
import { RUN_TARGETS_FILE } from "@intentic/sandbox-contract/schemas/run-targets";
import { createApp } from "../app.js";
import { testConfig } from "../env.config.testing.js";
import { clientFor, errorCode, proven } from "../harness/route-client.testing.js";
import { fakeHistory, tempWorkspace } from "../harness/route-fakes.testing.js";
import { services } from "../harness/route-services.testing.js";
import { createRunGrants } from "../hosts/device-door.js";
import { fakeProcesses } from "../processes/processes-slice.testing.js";
import { turnProof } from "../seams/workload-stamp.js";
import { diskTree } from "./disk-tree.testing.js";
import { UnknownArchiveError } from "./files/archive/workspace-extract.js";
import { createWorkspaceTrash } from "./files/trash/workspace-trash.js";
import { MAX_RAW_BYTES } from "./files/workspace-files-download.js";
import { writeWorkspaceFileStream } from "./files/workspace-files-upload.js";
import {
    copyWorkspacePath,
    makeWorkspaceDir,
    moveWorkspacePath,
    openWorkspaceFile,
    readWorkspaceFile,
    readWorkspaceFileWindow,
    statWorkspaceFileSize,
} from "./files/workspace-files.js";
import { fakeFiles } from "./workspace-slice.testing.js";
import { workspacePaths } from "./workspace.js";

// Workspace routes, driven over the daemon's HTTP surface exactly as the browser drives them, over a real temp workspace.

type Files = Parameters<typeof fakeFiles>[0];

// The app over `workspace` with the daemon's own file service; `overrides` stand in for what a test cannot do for real.
const appOver = (workspace: ReturnType<typeof workspacePaths>, overrides: Files = {}, more: Parameters<typeof services>[0] = {}) =>
    createApp(
        services({
            workspace,
            files: fakeFiles({
                read: readWorkspaceFile,
                readWindow: readWorkspaceFileWindow,
                writeStream: writeWorkspaceFileStream,
                open: openWorkspaceFile,
                size: statWorkspaceFileSize,
                mkdir: makeWorkspaceDir,
                trash: createWorkspaceTrash(join(workspace.root, STATE_DIR, "local", "trash")),
                move: moveWorkspacePath,
                copy: copyWorkspacePath,
                ...overrides,
            }),
            ...more,
        }),
    );

const workspaceWith = async (files: Readonly<Record<string, string | Uint8Array>>): Promise<ReturnType<typeof workspacePaths>> => {
    const workspace = tempWorkspace([]);
    await diskTree(files, workspace.root);
    return workspace;
};
const picture = (width: number, height: number): Promise<Buffer> =>
    sharp({ create: { width, height, channels: 3, background: { r: 10, g: 120, b: 200 } } }).png().toBuffer();
const bytesOf = async (response: Response): Promise<Buffer> => Buffer.from(await response.arrayBuffer());

test("a person's file changes ping history for a snapshot of their own", async () => {
    let pings = 0;
    const workspace = await workspaceWith({ "old.md": "old" });
    const app = appOver(workspace, {}, { history: fakeHistory({ notifyUserWrite: () => pings++ }) });
    const client = clientFor(app);
    await client.workspace.mkdir({ path: "notes" });
    expect((await app.request("/workspace/upload?path=notes/todo.txt", { method: "POST", body: "hi" })).status).toBe(200);
    await client.workspace.delete({ path: "old.md" });
    expect(pings).toBe(3);
});

test("an archive answers like the folder it holds, nothing writes into one, and copy gets a member out", async () => {
    const workspace = await workspaceWith({ ".staging/site/index.html": "<h1>hi</h1>", "drops/keep.txt": "" });
    const archive = join(workspace.root, "drops", "site.tar.gz");
    await promisify(execFile)("tar", ["-c", "-z", "-f", archive, "-C", join(workspace.root, ".staging"), "site"]);
    const client = clientFor(appOver(workspace));

    // The archive is a folder here: `site/` was its own name, so its contents sit one level in, as Extract lands them.
    expect(await client.workspace.children({ path: "drops/site.tar.gz" })).toEqual({
        entries: [{ name: "index.html", path: "drops/site.tar.gz/index.html", type: "file", size: 11, mtime: expect.any(Number) }],
        hidden: 0,
    });
    expect(await errorCode(client.workspace.mkdir({ path: "drops/site.tar.gz/new" }))).toBe("BAD_REQUEST");
    expect(await errorCode(client.workspace.delete({ path: "drops/site.tar.gz/index.html" }))).toBe("BAD_REQUEST");
    expect(await errorCode(client.workspace.move({ from: "drops/site.tar.gz/index.html", to: "index.html" }))).toBe("BAD_REQUEST");
    expect(await errorCode(client.workspace.copy({ from: "drops/keep.txt", to: "drops/site.tar.gz/index.html" }))).toBe("BAD_REQUEST");

    expect(await client.workspace.copy({ from: "drops/site.tar.gz/index.html", to: "index.html" })).toEqual({ ok: true });
    expect(await readFile(join(workspace.root, "index.html"), "utf8")).toBe("<h1>hi</h1>");
    // The archive itself stays an ordinary file.
    expect(await client.workspace.delete({ path: "drops/site.tar.gz" })).toMatchObject({ ok: true });
});

test("workspace.file reads the window asked for, answers a missing file as absent, and refuses one outside", async () => {
    const client = clientFor(appOver(await workspaceWith({ "app/big.log": "one\ntwo\ntail\n" })));
    expect(await client.workspace.file({ path: "app/big.log", offset: -5, limit: 64 })).toEqual({
        present: true,
        path: "app/big.log",
        content: "tail\n",
        size: 13,
        offset: 8,
        bytes: 5,
        // No conversation named means the shared tree answered.
        shared: true,
    });
    expect(await client.workspace.file({ path: "app/nope.ts" })).toEqual({ present: false, path: "app/nope.ts" });
    expect(await errorCode(client.workspace.file({ path: "../../etc/passwd" }))).toBe("BAD_REQUEST");
});

test("GET /workspace/raw streams bytes of any size with a content-type, revalidates into a 304, 404s missing, 400s escape", async () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
    const huge = { size: MAX_RAW_BYTES + 1, tag: `W/"huge"`, body: () => new Blob([png]).stream() };
    const app = appOver(await workspaceWith({ "app/logo.png": png, "app/huge.png": "" }), {
        open: async (absPath) => (absPath.endsWith("/huge.png") ? huge : openWorkspaceFile(absPath)),
    });
    const ok = await app.request("/workspace/raw?path=app/logo.png");
    expect([ok.status, ok.headers.get("content-type"), ok.headers.get("cache-control")]).toEqual([200, "image/png", "private, no-cache"]);
    expect(await bytesOf(ok)).toEqual(png);
    const again = await app.request("/workspace/raw?path=app/logo.png", { headers: { "if-none-match": ok.headers.get("etag") ?? "" } });
    expect([again.status, await again.text()]).toEqual([304, ""]);
    expect((await app.request("/workspace/raw?path=app/logo.png", { headers: { "if-none-match": `W/"stale"` } })).status).toBe(200);
    // Past what the daemon would hold whole in memory, still served, saying its full length.
    const large = await app.request("/workspace/raw?path=app/huge.png");
    expect([large.status, large.headers.get("content-length")]).toEqual([200, String(MAX_RAW_BYTES + 1)]);
    await large.body?.cancel();
    expect((await app.request("/workspace/raw?path=app/missing.png")).status).toBe(404);
    expect((await app.request("/workspace/raw?path=../../etc/passwd")).status).toBe(400);
});

// Real picture and real encoder, since what is being pinned is which bytes come back for which Accept.
test("GET /workspace/thumb answers the size asked for, in the format the reader decodes, and says it varies by Accept", async () => {
    const app = appOver(await workspaceWith({ "shot.png": await picture(1200, 800) }));
    const thumb = (query: string, headers: Record<string, string> = {}) => app.request(`/workspace/thumb?path=shot.png${query}`, { headers });
    // Vary as a list, since the CORS layer adds its own entry beside this route's.
    const varies = (response: Response): string[] => (response.headers.get("vary") ?? "").split(/,\s*/);
    const avif = await thumb("&size=view", { accept: "image/avif,image/webp,*/*" });
    expect([avif.status, avif.headers.get("content-type")]).toEqual([200, "image/avif"]);
    expect(varies(avif)).toContain("Accept");
    expect((await sharp(await bytesOf(avif)).metadata()).width).toBe(1200);
    expect((await thumb("&size=view", { accept: "image/webp,*/*" })).headers.get("content-type")).toBe("image/webp");
    // No size is the home's tile, whole inside its 256px box.
    expect((await sharp(await bytesOf(await thumb(""))).metadata()).width).toBe(256);
    const again = await thumb("&size=view", { accept: "image/avif", "if-none-match": avif.headers.get("etag") ?? "" });
    expect(again.status).toBe(304);
    expect(varies(again)).toContain("Accept");
    expect((await thumb("&size=poster")).status).toBe(400);
});

test("GET /workspace/media serves byte ranges off disk, and refuses one past the end", async () => {
    const app = appOver(await workspaceWith({ "clip.mp4": "0123456789" }));
    const media = (range?: string) => app.request("/workspace/media?path=clip.mp4", range === undefined ? {} : { headers: { range } });
    const whole = await media();
    expect([whole.status, whole.headers.get("content-type"), whole.headers.get("accept-ranges")]).toEqual([200, "video/mp4", "bytes"]);
    expect([whole.headers.get("content-length"), await whole.text()]).toEqual(["10", "0123456789"]);
    // Open-ended is the seek a scrubber drag issues; a suffix is how a player finds an MP4 index written after the media.
    for (const [range, served, text] of [
        ["bytes=2-4", "bytes 2-4/10", "234"],
        ["bytes=7-", "bytes 7-9/10", "789"],
        ["bytes=-3", "bytes 7-9/10", "789"],
    ] as const) {
        const part = await media(range);
        expect([range, part.status, part.headers.get("content-range"), await part.text()]).toEqual([range, 206, served, text]);
    }
    const past = await media("bytes=99-");
    expect([past.status, past.headers.get("content-range")]).toEqual([416, "bytes */10"]);
    expect((await app.request("/workspace/media?path=missing.mp4")).status).toBe(404);
    expect((await app.request("/workspace/media?path=../../etc/passwd")).status).toBe(400);
});

// A ticket is a credential in a URL that lives for hours: it opens one path, and ends with the person who minted it
// (members.routes.ts removes one; signing every browser out ends them all).
test("a media ticket opens only its own path, and revoking who minted it ends it and their downloads", async () => {
    const workspace = await workspaceWith({ "clip.mp4": "video", "other.mp4": "other" });
    const svc = services({
        workspace,
        files: fakeFiles({ size: statWorkspaceFileSize }),
        auth: { authorize: async () => proven("member@example.com", "collaborator"), authorizeOwner: async () => {} },
    });
    const app = createApp(svc);
    const { ticket } = await clientFor(app).workspace.mediaTicket({ path: "clip.mp4" });
    const download = await clientFor(app).workspace.downloadTicket({ paths: ["clip.mp4"] });
    const opens = async (query: string): Promise<number> => (await app.request(`/workspace/media?path=${query}`)).status;
    // Replayable by design: playback redeems the same ticket for every range it asks for.
    expect([await opens(`clip.mp4&ticket=${ticket}`), await opens(`clip.mp4&ticket=${ticket}`)]).toEqual([200, 200]);
    expect([await opens(`other.mp4&ticket=${ticket}`), await opens("clip.mp4")]).toEqual([401, 401]);
    expect(await errorCode(clientFor(app).workspace.mediaTicket({ path: "missing.mp4" }))).toBe("NOT_FOUND");

    svc.mediaTickets.revoke("someone-else@example.com");
    expect(await opens(`clip.mp4&ticket=${ticket}`)).toBe(200);
    svc.mediaTickets.revoke("member@example.com");
    expect(await opens(`clip.mp4&ticket=${ticket}`)).toBe(401);
    expect(svc.mediaTickets.bound(download.ticket)).toBeUndefined();
});

test("workspace.dimensions measures a folder's pictures and leaves out what it cannot", async () => {
    const app = appOver(await workspaceWith({ "shots/wide.png": await picture(640, 360), "shots/notes.md": "# notes" }));
    const { items } = await clientFor(app).workspace.dimensions({ paths: ["shots/wide.png", "shots/notes.md", "shots/gone.png", "../../etc/shadow.png"] });
    expect(items).toEqual([{ path: "shots/wide.png", width: 640, height: 360 }]);
});

// A folder already in the workspace that links elsewhere passes every lexical check, while the write follows the link:
// out of /work, or into the vault. Both are refused on where the write really lands.
test("POST /workspace/upload refuses a write that climbs or is linked out of the workspace, or into its control plane", async () => {
    const workspace = await workspaceWith({ [`${STATE_DIR}/secrets/auth/x.json`]: "{}", "notes/a.md": "" });
    const outside = await mkdtemp(join(tmpdir(), "upload-outside-"));
    await symlink(outside, join(workspace.root, "notes/out"));
    await symlink(join(workspace.root, STATE_DIR, "secrets/auth"), join(workspace.root, "notes/k"));
    const app = appOver(workspace);
    const upload = async (path: string): Promise<number> => (await app.request(`/workspace/upload?path=${path}`, { method: "POST", body: "x" })).status;

    expect(await upload("../../etc/passwd")).toBe(400);
    expect(await upload("notes/out/planted.sh")).toBe(400);
    expect(existsSync(join(outside, "planted.sh"))).toBe(false);
    expect(await upload("notes/k/acc.json")).toBe(404);
    expect(existsSync(join(workspace.root, STATE_DIR, "secrets/auth/acc.json"))).toBe(false);
    expect(await upload("notes/ok.bin")).toBe(200);
    expect(await readFile(join(workspace.root, "notes/ok.bin"), "utf8")).toBe("x");
});

test("the daemon's control plane is unreachable through the generic file API; its feature subtrees are not", async () => {
    // Each path is sandbox control state or the root's own .git; both answer as if absent.
    const controlPlane = [
        `${STATE_DIR}/identity/owner.json`,
        `${STATE_DIR}/identity/members.json`,
        `${STATE_DIR}/config/capabilities.json`,
        `${STATE_DIR}/claude.json`,
        `${STATE_DIR}/secrets/auth/codex/acc/auth.json`,
        `${STATE_DIR}/secrets/auth/future-provider/token.json`,
        `${STATE_DIR}/records/sessions/claude/projects/-work/session.jsonl`,
        `${STATE_DIR}/local/browser/reddit/Default/Cookies`,
        ".git",
        ".git/config",
    ];
    // A nested .intentic and a nested .git are ordinary content.
    const open = [`${STATE_DIR}/records/artifacts/attachments/u1/pic.png`, `${STATE_DIR}/ui/index.html`, `app/${STATE_DIR}/identity/owner.json`, "app/.git/config", "app/.env"];
    const writes: string[] = [];
    const app = appOver(tempWorkspace([]), {
        writeStream: async (absPath) => void writes.push(absPath),
        open: async () => ({ size: 4, tag: `W/"4"`, body: () => new Blob(["bits"]).stream() }),
    });
    for (const [paths, status] of [[controlPlane, 404], [open, 200]] as const) {
        for (const path of paths) {
            expect([path, (await app.request(`/workspace/upload?path=${path}`, { method: "POST", body: "x" })).status]).toEqual([path, status]);
            expect([path, (await app.request(`/workspace/raw?path=${path}`)).status]).toEqual([path, status]);
        }
    }
    expect(writes).toHaveLength(open.length);
});

test("POST /workspace/upload with x-intentic-base-hash refuses a stale write and passes a matching one", async () => {
    const workspace = await workspaceWith({ "app/index.ts": "hello" });
    const app = appOver(workspace);
    const save = async (path: string, body: string, hash?: string): Promise<number> =>
        (await app.request(`/workspace/upload?path=${path}`, { method: "POST", body, headers: hash === undefined ? {} : { "x-intentic-base-hash": hash } })).status;
    // sha256 of "hello", hardcoded to pin the wire algorithm (utf8 text → sha256 hex) the browser speaks.
    const hello = "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824";
    expect(await save("app/index.ts", "edited", hello)).toBe(200);
    // It moved on since that read, or went: a conflict, and nothing written.
    expect([await save("app/index.ts", "lost", hello), await save("app/gone.ts", "lost", hello)]).toEqual([409, 409]);
    expect(await readFile(join(workspace.root, "app/index.ts"), "utf8")).toBe("edited");
    // No hash is the unguarded path (a drag-drop upload, a new file).
    expect(await save("app/index.ts", "dropped")).toBe(200);
});

test("POST /workspace/upload places a later part at its offset and rejects one that is no position", async () => {
    const workspace = await workspaceWith({ "app/big.bin": "abc" });
    const app = appOver(workspace);
    const part = async (offset: string): Promise<number> => (await app.request(`/workspace/upload?path=app/big.bin&offset=${offset}`, { method: "POST", body: "def" })).status;
    expect([await part("3"), await part("-1"), await part("nope")]).toEqual([200, 400, 400]);
    expect(await readFile(join(workspace.root, "app/big.bin"), "utf8")).toBe("abcdef");
});

// The editor gzips an upload that compresses; what lands is the decoded bytes, and the cap counts those as they reach the
// disk, whatever length was declared. The unencoded body never ends, so only a counted write can answer at all.
test("an upload past the cap is a 413 that leaves no file, encoded or endless; one that fits lands decoded; another coding is a 415", async () => {
    const workspace = tempWorkspace([]);
    const cap = 64 * 1024;
    const app = appOver(workspace, { writeStream: (absPath, body, _limit, offset) => writeWorkspaceFileStream(absPath, body, cap, offset) });
    const text = "export const value = 1;\n".repeat(400);
    const post = async (path: string, body: BodyInit, encoding?: string): Promise<number> =>
        // SAFETY: `duplex` is required by the runtime for a stream body but missing from the DOM RequestInit type.
        (await app.request(path, { method: "POST", body, duplex: "half", headers: encoding === undefined ? {} : { "content-encoding": encoding } } as RequestInit)).status;

    expect(await post("/workspace/upload?path=notes/a.ts", gzipSync(text), "gzip")).toBe(200);
    expect(await readFile(join(workspace.root, "notes/a.ts"), "utf8")).toBe(text);
    const tar = pack();
    tar.entry({ name: "dropped/src/index.ts" }, text);
    tar.finalize();
    expect(await post("/workspace/upload-archive", gzipSync(Buffer.concat(await Array.fromAsync(tar as AsyncIterable<Buffer>))), "gzip")).toBe(200);
    expect(await readFile(join(workspace.root, "dropped/src/index.ts"), "utf8")).toBe(text);

    const endless = new ReadableStream<Uint8Array>({ pull: (controller) => controller.enqueue(new Uint8Array(4096)) });
    expect(await post("/workspace/upload?path=notes/bomb.bin", gzipSync(new Uint8Array(cap * 4)), "gzip")).toBe(413);
    expect(await post("/workspace/upload?path=notes/huge.bin", endless)).toBe(413);
    expect(await post("/workspace/upload?path=notes/b.ts", "x", "compress")).toBe(415);
    expect(["bomb.bin", "huge.bin", "b.ts"].filter((name) => existsSync(join(workspace.root, "notes", name)))).toEqual([]);
});

test("workspace.delete sends an entry to the trash, and restore brings it back, beside a newcomer that took its name", async () => {
    const workspace = await workspaceWith({ "drops/photos/a.jpg": "one" });
    const client = clientFor(appOver(workspace));
    const deleted = await client.workspace.delete({ path: "drops/photos" });
    expect(existsSync(join(workspace.root, "drops", "photos"))).toBe(false);
    // Nothing there: nothing to take back.
    expect(await client.workspace.delete({ path: "drops/never" })).toEqual({ ok: true });

    await mkdir(join(workspace.root, "drops", "photos"));
    expect(await client.workspace.restore({ trashed: deleted.trashed ?? "" })).toEqual({ path: "drops/photos (restored)" });
    expect(await readFile(join(workspace.root, "drops", "photos (restored)", "a.jpg"), "utf8")).toBe("one");
    // Once restored, the id is spent; a forged one names nothing either.
    expect(await errorCode(client.workspace.restore({ trashed: deleted.trashed ?? "" }))).toBe("NOT_FOUND");
    expect(await errorCode(client.workspace.restore({ trashed: "../../etc" }))).toBe("NOT_FOUND");
});

test("a move never lands on an entry already there, nor outside the workspace: the file it would have replaced is untouched", async () => {
    const workspace = await workspaceWith({ "a/notes.md": "moving", "b/notes.md": "precious" });
    const client = clientFor(appOver(workspace));
    const read = (path: string): Promise<string> => readFile(join(workspace.root, path), "utf8");
    expect(await errorCode(client.workspace.move({ from: "a/notes.md", to: "b/notes.md" }))).toBe("CONFLICT");
    expect(await errorCode(client.workspace.move({ from: "a/notes.md", to: "../escape" }))).toBe("BAD_REQUEST");
    expect([await read("a/notes.md"), await read("b/notes.md")]).toEqual(["moving", "precious"]);
    // A free name still moves, and a rename to the entry's own name is no collision with itself.
    expect(await client.workspace.move({ from: "a/notes.md", to: "b/notes 2.md" })).toEqual({ ok: true });
    expect(await client.workspace.move({ from: "b/notes 2.md", to: "b/notes 2.md" })).toEqual({ ok: true });
    expect(await read("b/notes 2.md")).toBe("moving");
    expect(await errorCode(client.workspace.mkdir({ path: "../evil" }))).toBe("BAD_REQUEST");
});

test("the folders the control plane sits in stay put: no delete, move or copy onto them, and a copy out leaves it behind", async () => {
    const workspace = await workspaceWith({
        [`${STATE_DIR}/identity/owner.json`]: "real",
        [`${STATE_DIR}/identity/notes.md`]: "mine",
        [`${STATE_DIR}/config/approvals/a.json`]: "{}",
        "evil/identity/owner.json": "forged",
    });
    await symlink(join(workspace.root, STATE_DIR), join(workspace.root, "state"));
    const client = clientFor(appOver(workspace));

    for (const path of [STATE_DIR, `${STATE_DIR}/identity`, `${STATE_DIR}/local`, `./${STATE_DIR}/`]) {
        expect([path, await errorCode(client.workspace.delete({ path }))]).toEqual([path, "BAD_REQUEST"]);
        expect([path, await errorCode(client.workspace.move({ from: path, to: "elsewhere" }))]).toEqual([path, "BAD_REQUEST"]);
    }
    // A copy onto one merges into it; through a symlink that leads there just the same.
    expect(await errorCode(client.workspace.copy({ from: "evil", to: STATE_DIR }))).toBe("BAD_REQUEST");
    expect(await errorCode(client.workspace.copy({ from: "evil", to: "state" }))).toBe("BAD_REQUEST");
    expect(await errorCode(client.workspace.move({ from: "evil/identity", to: `${STATE_DIR}/identity` }))).toBe("BAD_REQUEST");
    expect(await readFile(join(workspace.root, STATE_DIR, "identity", "owner.json"), "utf8")).toBe("real");

    // Copied out, the group arrives without its locked entries; what is inside one stays ordinary content.
    expect(await client.workspace.copy({ from: `${STATE_DIR}/identity`, to: "backup" })).toEqual({ ok: true });
    expect(existsSync(join(workspace.root, "backup", "owner.json"))).toBe(false);
    expect(await readFile(join(workspace.root, "backup", "notes.md"), "utf8")).toBe("mine");
    expect((await client.workspace.delete({ path: `${STATE_DIR}/config/approvals` })).trashed).toMatch(/^[a-z0-9]+-[a-f0-9]{8}$/);
});

test("workspace.extract answers with the workspace path it landed at, and a format nothing here unpacks is the caller's mistake", async () => {
    const extract = async (archive: string): Promise<string> => {
        if (!archive.endsWith(".zip")) {
            throw new UnknownArchiveError(archive);
        }
        return archive.replace(/\.zip$/, "");
    };
    const client = clientFor(appOver(workspacePaths(WORKSPACE_ROOT), { extract }));
    expect(await client.workspace.extract({ path: "drops/site.zip" })).toEqual({ path: "drops/site" });
    expect(await errorCode(client.workspace.extract({ path: "bundle.7z" }))).toBe("BAD_REQUEST");
    expect(await errorCode(client.workspace.extract({ path: "../evil.zip" }))).toBe("BAD_REQUEST");
});

test("an app that works on one of the owner's computers holds the grant for that one while it runs", async () => {
    const targets = [
        { name: "install", command: "python3 install.py", device: "laptop" },
        { name: "web", command: "pnpm dev" },
        { name: "game", command: "cargo run", device: "laptop", artifact: "target/game.exe" },
    ];
    const workspace = await workspaceWith({ [`shop/${RUN_TARGETS_FILE}`]: JSON.stringify({ targets }) });
    const processes = fakeProcesses();
    const runGrants = createRunGrants();
    const app = appOver(workspace, {}, { processes, runGrants });
    const client = clientFor(app);
    const grantOf = async (name: string): Promise<string> => {
        await client.workspace.startApp({ repo: "shop", app: name });
        return processes.specs.at(-1)?.env?.["INTENTIC_RUN_GRANT"] ?? "";
    };

    const first = await grantOf("install");
    expect([runGrants.allows(first, "laptop"), runGrants.allows(first, "desk")]).toEqual([true, false]);
    // Only what works on a computer from here: one that serves a page, or runs here though it can be carried there, acts on none.
    expect([await grantOf("web"), await grantOf("game")]).toEqual(["", ""]);

    // An agent's turn acts on the computers its own role reaches, and is handed no more by starting the app.
    const turn = { "x-intentic-conversation": "conv", "x-intentic-turn-proof": turnProof("conv") };
    const started = await app.request("/workspace/repos/shop/apps/install/start", { method: "POST", headers: turn });
    expect([started.status, processes.specs.at(-1)?.env?.["INTENTIC_RUN_GRANT"]]).toEqual([200, undefined]);

    const second = await grantOf("install");
    expect([runGrants.allows(first, "laptop"), runGrants.allows(second, "laptop")]).toEqual([false, true]);
    await client.workspace.stopApp({ repo: "shop", app: "install" });
    expect(runGrants.allows(second, "laptop")).toBe(false);
});

test("a repository is cloned or started with its git dir on /history, never over a taken, reserved or climbing name", async () => {
    const workspace = tempWorkspace([{ name: "shop" }]);
    const calls: unknown[] = [];
    const client = clientFor(
        appOver(workspace, {}, {
            git: {
                status: async () => ({ branch: "main", dirty: false, files: [] }),
                listFiles: async () => [],
                clone: async (parentDir, name, _url, options) => void calls.push(["clone", join(parentDir, name), options?.separateGitDir]),
                init: async (dir, gitDir) => void calls.push(["init", dir, gitDir]),
                commitAll: async (dir, message) => calls.push(["commit", dir, message]) > 0,
            },
        }),
    );
    const gitDir = (name: string): string => join(testConfig.historyRoot, "gits", name);
    expect(await client.workspace.addRepo({ name: "extra", cloneUrl: "https://example.com/extra.git" })).toEqual({ name: "extra", path: "extra" });
    expect(await client.workspace.createRepo({ name: "notes" })).toEqual({ name: "notes", path: "notes" });
    const made = [
        ["clone", join(workspace.root, "extra"), gitDir("extra")],
        ["init", join(workspace.root, "notes"), gitDir("notes")],
        ["commit", join(workspace.root, "notes"), "Start notes"],
    ];
    expect(calls).toEqual(made);
    expect(await readFile(join(workspace.root, "notes", "README.md"), "utf8")).toBe("# notes\n");

    for (const [name, code] of [["shop", "CONFLICT"], ["root", "BAD_REQUEST"], ["intent", "BAD_REQUEST"], ["../evil", "BAD_REQUEST"]] as const) {
        expect([name, await errorCode(client.workspace.createRepo({ name }))]).toEqual([name, code]);
        expect([name, await errorCode(client.workspace.addRepo({ name, cloneUrl: "https://example.com/x.git" }))]).toEqual([name, code]);
    }
    expect(calls).toEqual(made);
});

// The binary side of a diff, which the JSON routes can only flag: the blob must come back as raw bytes, and the rev-spec
// pair must match the clicked row.
describe("GET /diff/raw", () => {
    const repository = async () => {
        const root = await mkdtemp(join(tmpdir(), "intentic-diff-raw-"));
        const git = async (...args: string[]): Promise<string> =>
            (await promisify(execFile)("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-C", root, ...args])).stdout.trim();
        await git("init", "-q");
        const commit = async (path: string, bytes: Uint8Array): Promise<string> => {
            await writeFile(join(root, path), bytes);
            await git("add", "-A");
            await git("commit", "-q", "-m", "c");
            return git("rev-parse", "HEAD");
        };
        const app = appOver(workspacePaths(root));
        return { root, commit, raw: async (query: string) => app.request(`/diff/raw?repo=root&${query}`) };
    };

    test("streams a side's bytes: blob for the index side, disk for the worktree side, both blobs of a commit", async () => {
        const { root, commit, raw } = await repository();
        // Bytes git can't round-trip as text: a NUL, a lone 0x80 (invalid utf8 alone), and 0xff.
        const first = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x80, 0xff]);
        const second = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x81, 0xfe, 0x01]);
        const edited = Buffer.from([0x00, 0xff, 0x02]);
        await commit("logo.png", first);
        const sha = await commit("logo.png", second);
        await writeFile(join(root, "logo.png"), edited);

        const before = await raw("source=working&path=logo.png&side=unstaged&which=before");
        expect([before.status, before.headers.get("content-type")]).toEqual([200, "image/png"]);
        expect(await bytesOf(before)).toEqual(second);
        for (const [query, bytes] of [
            ["source=working&side=unstaged&which=after", edited],
            // Nothing staged: the index holds the committed blob on both sides, unlike unstaged above.
            ["source=working&side=staged&which=after", second],
            [`source=commit&sha=${sha}&which=before`, first],
            [`source=commit&sha=${sha}&which=after`, second],
        ] as const) {
            expect([query, await bytesOf(await raw(`${query}&path=logo.png`))]).toEqual([query, bytes]);
        }
        for (const [query, status] of [
            // A side the file never had is a 404, not an empty body a browser would draw as a corrupt image.
            ["source=working&side=unstaged&which=before&path=fresh.png", 404],
            ["source=working&side=unstaged&which=sideways&path=logo.png", 400],
            ["source=working&side=nonsense&which=before&path=logo.png", 400],
            ["source=nonsense&which=before&path=logo.png", 400],
            ["source=working&side=unstaged&which=after&path=../../etc/passwd", 400],
            // The sha reaches git's rev-spec parser, so only one that is a sha gets there.
            ["source=commit&sha=HEAD~1&which=after&path=logo.png", 400],
        ] as const) {
            expect([query, (await raw(query)).status]).toEqual([query, status]);
        }
    });

    // The worktree side is read off a tree an agent writes: a link it left there, at the name or a folder on the way, must
    // not hand out the bytes of what it points at outside the repo, or in its control plane.
    test("refuses a worktree side a link leads out of the repo or into the control plane", async () => {
        const { root, raw } = await repository();
        const outside = await mkdtemp(join(tmpdir(), "intentic-diff-raw-outside-"));
        await writeFile(join(outside, "key.png"), "secret");
        await mkdir(join(root, STATE_DIR, "secrets", "auth"), { recursive: true });
        await writeFile(join(root, STATE_DIR, "secrets", "auth", "key.png"), "secret");
        await writeFile(join(root, "logo.png"), "mine");
        await symlink(join(outside, "key.png"), join(root, "planted.png"));
        await symlink(outside, join(root, "out"));
        await symlink(join(root, STATE_DIR), join(root, "state"));
        await symlink("logo.png", join(root, "alias.png"));
        const after = (path: string): Promise<Response> => raw(`source=working&path=${encodeURIComponent(path)}&side=unstaged&which=after`);
        for (const [path, status] of [["planted.png", 400], ["out/key.png", 400], ["state/secrets/auth/key.png", 404]] as const) {
            const response = await after(path);
            expect([path, response.status]).toEqual([path, status]);
            expect(await response.text()).not.toContain("secret");
        }
        // A link that stays inside the repo still shows what it points at.
        expect(await (await after("alias.png")).text()).toBe("mine");
    });

    // A checkout the view names but the daemon cannot open is the resolver's refusal, not a bare 500 with no reason.
    test("answers a checkout it cannot open with that refusal", async () => {
        const { raw } = await repository();
        const response = await raw(`source=working&side=staged&path=a.pdf&which=after&view=${encodeURIComponent(JSON.stringify({ agent: "gone" }))}`);
        expect([404, 412]).toContain(response.status);
        expect(await response.json()).toMatchObject({ error: expect.any(String) });
    });
});

test("workspace.derived serves a file's shadow with its provenance, and distinguishes no-shadow-yet from no-reader", async () => {
    const bytes = "pretend document bytes";
    const shadow = `${STATE_DIR}/local/cache/derived/docs`;
    const workspace = await workspaceWith({
        "docs/spec.docx": bytes,
        [`${shadow}/spec.docx.md`]: [
            "---",
            "source: docs/spec.docx",
            // The real hash of the bytes above: freshness here is content, never a timestamp.
            `sha256: ${createHash("sha256").update(bytes).digest("hex")}`,
            "deriver: docx v1",
            "derived_at: 2026-09-01T10:00:00.000Z",
            'title: "Quarterly plan"',
            'note: "showing 200 of 4,000 rows"',
            "---",
            "",
            "# Quarterly plan",
            "",
        ].join("\n"),
        // Same shadow, but the file moved on underneath it.
        "docs/edited.docx": "bytes that changed after the derivation",
        [`${shadow}/edited.docx.md`]: "---\nsource: docs/edited.docx\nsha256: stale\nderiver: docx v1\n---\n\n# Old text\n",
        // A derivable file nobody has derived yet: the PNG signature, so magic rather than the name answers for it.
        "docs/logo.png": Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        "docs/main.ts": "export const go = 1;\n",
    });
    const client = clientFor(appOver(workspace));
    expect(await client.workspace.derived({ path: "docs/spec.docx" })).toMatchObject({
        present: true,
        content: "# Quarterly plan\n",
        deriver: "docx v1",
        title: "Quarterly plan",
        // The cap the derivation hit rides with the text, or text that was cut reads as the whole document.
        notes: ["showing 200 of 4,000 rows"],
        stale: false,
        state: "idle",
    });
    expect(await client.workspace.derived({ path: "docs/edited.docx" })).toMatchObject({ present: true, content: "# Old text\n", stale: true });
    expect(await client.workspace.derived({ path: "docs/logo.png" })).toMatchObject({ present: false, derivable: true, state: "idle" });
    expect(await client.workspace.derived({ path: "docs/main.ts" })).toMatchObject({ present: false, derivable: false, state: "undeliverable" });
    expect(await client.workspace.derived({ path: "docs/absent.pdf" })).toMatchObject({ present: false, derivable: false });
    expect(await errorCode(client.workspace.derived({ path: "../../etc/passwd" }))).toBe("BAD_REQUEST");
    expect(await errorCode(client.workspace.derived({ path: `${STATE_DIR}/secrets/auth/claude/auth.json` }))).toBe("NOT_FOUND");
});
