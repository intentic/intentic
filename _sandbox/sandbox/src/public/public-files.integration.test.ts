import { mkdtemp, mkdir, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { listPublicFiles, resolvePublicFile } from "./public-files.js";

// The outbox's guards against a real directory; resolvePublicFile takes its root as an argument so these run against a
// temp dir. Every refusal 404s identically to a stranger; the reason is only visible via listPublicFiles.

const outbox = async (files: Record<string, string>): Promise<string> => {
    const root = await mkdtemp(join(tmpdir(), "outbox-"));
    for (const [path, content] of Object.entries(files)) {
        const abs = join(root, path);
        await mkdir(join(abs, ".."), { recursive: true });
        await writeFile(abs, content);
    }
    return root;
};

const served = async (root: string, url: string): Promise<boolean> => (await resolvePublicFile(root, url)).kind === "file";

test("a file is served with the type its extension names, and an unknown one downloads", async () => {
    const root = await outbox({ "report.pdf": "%PDF-1.4", "archive.tar.zst": "binary" });
    expect(await resolvePublicFile(root, "/report.pdf")).toMatchObject({ kind: "file", type: "application/pdf", inline: true });
    expect(await resolvePublicFile(root, "/archive.tar.zst")).toMatchObject({ kind: "file", type: "application/octet-stream", inline: false });
});

test("a directory serves its index.html and never a listing", async () => {
    const root = await outbox({ "site/index.html": "<h1>hi</h1>", "bare/note.txt": "no index here" });
    expect(await served(root, "/site")).toBe(true);
    expect(await served(root, "/site/")).toBe(true);
    // The directory exists and has a file in it: listing it would be the leak.
    expect(await resolvePublicFile(root, "/bare")).toMatchObject({ kind: "refused", status: 404 });
    expect(await resolvePublicFile(root, "/")).toMatchObject({ kind: "refused", status: 404 });
});

test("traversal out of the outbox is refused however it is spelled", async () => {
    const root = await outbox({ "ok.txt": "fine" });
    await writeFile(`${root}-outside.txt`, "secret");
    for (const up of ["/..", "/%2e%2e", "/site/../..", "/..%2F."]) {
        expect(await served(root, `${up}/${basename(root)}-outside.txt`)).toBe(false);
    }
});

// The high-precision half names its own issuer, so a match is evidence. A generic "secret-ish word near a long value" rule
// would refuse ordinary pages too, and a publisher whose page is refused stops trusting the feature.
test("a hidden path, a credential's name and a known token's shape are refused; pages that merely mention secrets are served", async () => {
    const refused = {
        ".env": "TOKEN=abc",
        "site/.git/config": "[core]",
        "server.pem": "x",
        "deploy.key": "x",
        id_rsa: "x",
        credentials: "x",
        "a.txt": "-----BEGIN RSA PRIVATE KEY-----\nMIIE...",
        "b.json": `{"aws":"AKIAIOSFODNN7EXAMPLE"}`,
        "c.txt": "ghp_abcdefghijklmnopqrstuvwxyz0123",
        "d.txt": "call it with sk-proj-abcdefghijklmnopqrstuvwxyz",
    };
    const open = {
        "docs.html": `<form><label>password</label><input name="password" type="password"></form>`,
        "guide.md": "Set your API key: paste it into the token field and press save.",
        "firebase.json": `{"apiKey":"replace-me-with-your-own-key-value"}`,
        // Compressed bytes can spell anything, so a binary type is not read for one.
        "shot.png": "AKIAIOSFODNN7EXAMPLE",
    };
    const root = await outbox({ ...refused, ...open });
    for (const path of Object.keys(refused)) {
        expect(await served(root, `/${path}`), path).toBe(false);
    }
    for (const path of Object.keys(open)) {
        expect(await served(root, `/${path}`), path).toBe(true);
    }
    // The owner's view explains itself: every file, with the reason it was refused.
    const listed = Object.fromEntries((await listPublicFiles(root)).map((entry) => [entry.path, entry.blocked]));
    expect(Object.keys(listed).toSorted()).toEqual([...Object.keys(refused), ...Object.keys(open)].toSorted());
    expect(listed).toMatchObject({ ".env": "hidden", "server.pem": "credential-name", "c.txt": "credential-content", "docs.html": undefined });
});

// The requested name says nothing: `/logo.png -> .env` would serve, and its `.png` would skip the content sniff too. The
// listing must agree, or it promises links that 404 and hides ones that would have leaked.
test("a symlink is judged by the file it resolves to, by the serve path and the listing alike", async () => {
    const root = await outbox({ ".env": "TOKEN=abc", "server.pem": "x", "v2/index.html": "<h1>hi</h1>" });
    await writeFile(`${root}-outside.txt`, "AWS keys live here");
    await symlink(join(root, ".env"), join(root, "logo.png"));
    await symlink(join(root, "server.pem"), join(root, "readme.txt"));
    await symlink(`${root}-outside.txt`, join(root, "innocent.txt"));
    await symlink(join(root, "v2", "index.html"), join(root, "latest.html"));

    expect(await served(root, "/logo.png")).toBe(false);
    expect(await served(root, "/readme.txt")).toBe(false);
    expect(await served(root, "/innocent.txt")).toBe(false);
    expect(await resolvePublicFile(root, "/latest.html")).toMatchObject({ kind: "file", type: "text/html; charset=utf-8" });
    expect(Object.fromEntries((await listPublicFiles(root)).map((entry) => [entry.path, entry.blocked]))).toEqual({
        ".env": "hidden",
        "logo.png": "hidden",
        "server.pem": "credential-name",
        "readme.txt": "credential-name",
        "innocent.txt": "escapes",
        "latest.html": undefined,
        "v2/index.html": undefined,
    });
});

test("an absent outbox answers exactly like a missing file: publishing is simply off", async () => {
    expect(await resolvePublicFile(join(tmpdir(), "no-such-outbox-dir"), "/anything.txt")).toMatchObject({ kind: "refused", status: 404 });
});
