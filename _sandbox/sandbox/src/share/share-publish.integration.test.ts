import { mkdtemp, mkdir, readFile, readdir, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { STATE_DIR } from "@intentic/constants";
import type { SharePayload } from "@intentic/sandbox-contract/events/transcript";
import { publishShare, shareRoot, unpublishShare } from "./share-publish.js";

// Pins the tree a share becomes, against a real directory, since the claims are about files reaching the open internet;
// what matters most is what's absent: a picture that never left the workspace, a page gone after unpublish.

// Stands in for the built page bundle; small on purpose, since what's tested is the copying, not the app.
const viewer = async (): Promise<string> => {
    const dir = await mkdtemp(join(tmpdir(), "share-viewer-"));
    await mkdir(join(dir, "assets"), { recursive: true });
    await writeFile(
        join(dir, "index.html"),
        `<!doctype html><html><head><title>Shared conversation</title>\n<script id="intentic-conversation" type="application/json">\nnull\n</script></head><body></body></html>`,
    );
    await writeFile(join(dir, "assets", "index.js"), "// the page");
    return dir;
};

// Where agents actually put the pictures a conversation showed, relative to the workspace.
const SHOTS = `${STATE_DIR}/records/artifacts/browser`;

// A workspace with pictures a conversation showed.
const workspace = async (): Promise<string> => {
    const dir = await mkdtemp(join(tmpdir(), "share-workspace-"));
    await mkdir(join(dir, SHOTS), { recursive: true });
    await writeFile(join(dir, `${SHOTS}/after.png`), "PNG-BYTES");
    return dir;
};

const payload = (): SharePayload => ({
    title: "Login redirect fix",
    sharedAt: 1786372320000,
    detail: "everything",
    messages: [{ role: "user", text: "fix it" }],
});

const exists = async (path: string): Promise<boolean> =>
    stat(path)
        .then(() => true)
        .catch(() => false);

it("publishes a page, its pictures, and one copy of the viewer every share loads", async () => {
    const [root, dist] = await Promise.all([workspace(), viewer()]);
    await publishShare(root, dist, "login-redirect-fix-3f9c", payload(), [{ source: `${SHOTS}/after.png`, published: "files/1-after.png" }]);

    const share = join(shareRoot(root), "login-redirect-fix-3f9c");
    // The page carries its own conversation; nothing needs to be running to read it.
    expect(await readFile(join(share, "index.html"), "utf8")).toContain(`"title":"Login redirect fix"`);
    // The picture is a copy beside the page; nothing here names a workspace path.
    expect(await readFile(join(share, "files/1-after.png"), "utf8")).toBe("PNG-BYTES");
    expect(await exists(join(shareRoot(root), "_viewer/assets/index.js"))).toBe(true);
});

// While the privacy shield is on, what is published of a picture is what the shield made of it: painted over, or
// nothing at all where it could not be read.
it("publishes a picture as the shield answers for it, and not at all where it answers nothing", async () => {
    const [root, dist] = await Promise.all([workspace(), viewer()]);
    await writeFile(join(root, `${SHOTS}/unreadable.png`), "NOT-AN-IMAGE");
    const seen: string[] = [];
    await publishShare(
        root,
        dist,
        "chat-7a8b",
        payload(),
        [
            { source: `${SHOTS}/after.png`, published: "files/1.png" },
            { source: `${SHOTS}/unreadable.png`, published: "files/2.png" },
        ],
        async (bytes) => {
            seen.push(bytes.toString("utf8"));
            return bytes.toString("utf8") === "PNG-BYTES" ? Buffer.from("PAINTED") : undefined;
        },
    );
    const share = join(shareRoot(root), "chat-7a8b");
    expect(seen).toEqual(["PNG-BYTES", "NOT-AN-IMAGE"]);
    expect(await readFile(join(share, "files/1.png"), "utf8")).toBe("PAINTED");
    expect(await exists(join(share, "files/2.png"))).toBe(false);
});

// A share is a snapshot re-taken under the same id; a second write must not leave the first one's leftovers.
it("re-sharing replaces what was there, pictures included", async () => {
    const [root, dist] = await Promise.all([workspace(), viewer()]);
    const id = "chat-1a2b";
    await publishShare(root, dist, id, payload(), [{ source: `${SHOTS}/after.png`, published: "files/1-after.png" }]);
    await publishShare(root, dist, id, payload(), []);

    expect(await exists(join(shareRoot(root), id, "index.html"))).toBe(true);
    expect(await exists(join(shareRoot(root), id, "files/1-after.png"))).toBe(false);
});

// Skipped rather than failing the share; the card then draws the picture's path as text. Mirrors what the outbox would
// refuse anyway.
it("never copies a picture from outside the workspace", async () => {
    const [root, dist] = await Promise.all([workspace(), viewer()]);
    await publishShare(root, dist, "chat-2b3c", payload(), [{ source: "../../etc/hosts", published: "files/1-hosts.png" }]);
    expect(await exists(join(shareRoot(root), "chat-2b3c", "files/1-hosts.png"))).toBe(false);
});

// The source is the agent's choice, named in a transcript: a picture beside the vault, or one reached through a folder
// that links into it or out of /work, must stay where it is. Only the records a conversation's pictures and pages live in
// are readable inside the control plane.
it("never copies from the control plane outside the records, nor through a symlinked folder", async () => {
    const [root, dist] = await Promise.all([workspace(), viewer()]);
    const vault = join(root, STATE_DIR, "secrets/auth");
    await mkdir(vault, { recursive: true });
    await writeFile(join(vault, "token.png"), "VAULT-BYTES");
    const outside = await mkdtemp(join(tmpdir(), "share-outside-"));
    await writeFile(join(outside, "host.png"), "HOST-BYTES");
    await mkdir(join(root, "notes"));
    await symlink(vault, join(root, "notes/k"));
    await symlink(outside, join(root, "notes/out"));
    // A link inside the records themselves, leading into the vault.
    await symlink(vault, join(root, SHOTS, "k"));
    await writeFile(join(vault, "page.html"), "<p>vault</p>");
    await publishShare(
        root,
        dist,
        "chat-7a8b",
        payload(),
        [
            { source: `${STATE_DIR}/secrets/auth/token.png`, published: "files/1-token.png" },
            { source: "notes/k/token.png", published: "files/2-token.png" },
            { source: "notes/out/host.png", published: "files/3-host.png" },
            { source: `${SHOTS}/k/token.png`, published: "files/4-token.png" },
        ],
        undefined,
        [
            { source: "notes/k/page.html", published: "files/page-1.html" },
            { source: `${STATE_DIR}/secrets/auth/page.html`, published: "files/page-2.html" },
        ],
    );
    const files = join(shareRoot(root), "chat-7a8b", "files");
    expect(await readdir(files).catch(() => [])).toEqual([]);
});

it("never copies a credential or unrelated document disguised as an image or a page", async () => {
    const [root, dist] = await Promise.all([workspace(), viewer()]);
    await writeFile(join(root, ".env"), "private");
    await writeFile(join(root, "ledger.txt"), "private");
    await symlink(".env", join(root, "logo.png"));
    await symlink("ledger.txt", join(root, "chart.png"));
    await symlink("ledger.txt", join(root, "page.html"));
    await publishShare(root, dist, "chat-4c5d", payload(), [
        { source: "logo.png", published: "files/1-logo.png" },
        { source: "chart.png", published: "files/2-chart.png" },
    ], undefined, [{ source: "page.html", published: "files/page-1.html" }]);
    expect(await exists(join(shareRoot(root), "chat-4c5d", "files"))).toBe(false);
});

it("still copies a picture from the records and from an ordinary workspace folder", async () => {
    const [root, dist] = await Promise.all([workspace(), viewer()]);
    await mkdir(join(root, "docs"));
    await writeFile(join(root, "docs/chart.png"), "CHART-BYTES");
    await publishShare(root, dist, "chat-8b9c", payload(), [
        { source: `${SHOTS}/after.png`, published: "files/1-after.png" },
        { source: "docs/chart.png", published: "files/2-chart.png" },
    ]);
    const files = join(shareRoot(root), "chat-8b9c", "files");
    expect((await readdir(files)).sort()).toEqual(["1-after.png", "2-chart.png"]);
});

it("stop sharing takes the page and its pictures, and switches publishing off behind the last one", async () => {
    const [root, dist] = await Promise.all([workspace(), viewer()]);
    await publishShare(root, dist, "chat-3c4d", payload(), [{ source: `${SHOTS}/after.png`, published: "files/1-after.png" }]);
    await unpublishShare(root, "chat-3c4d");

    // The outbox directory itself is what "publishing is on" means; with no share left, it goes too.
    expect(await exists(join(root, "public"))).toBe(false);
});

it("leaves the outbox alone when something else is still published", async () => {
    const [root, dist] = await Promise.all([workspace(), viewer()]);
    await publishShare(root, dist, "chat-4d5e", payload(), []);
    await writeFile(join(root, "public", "report.pdf"), "PDF");
    await unpublishShare(root, "chat-4d5e");

    expect(await readdir(join(root, "public"))).toEqual(["report.pdf"]);
});

it("keeps other shares when one is withdrawn", async () => {
    const [root, dist] = await Promise.all([workspace(), viewer()]);
    await publishShare(root, dist, "chat-5e6f", payload(), []);
    await publishShare(root, dist, "chat-6f7a", payload(), []);
    await unpublishShare(root, "chat-5e6f");

    expect(await exists(join(shareRoot(root), "chat-6f7a", "index.html"))).toBe(true);
    expect(await exists(join(shareRoot(root), "_viewer/index.html"))).toBe(true);
});
