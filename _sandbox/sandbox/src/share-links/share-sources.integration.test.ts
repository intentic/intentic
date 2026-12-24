import { mkdir, mkdtemp, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { STATE_DIR } from "@intentic/constants";
import { type PictureFilter, sharedPageText, sharedPictureBytes } from "./share-sources.js";

// Which files of a workspace a share may carry, against a real directory, since the claim is about bytes reaching the
// open internet: what matters most is what is absent.

// Where agents actually put the pictures a conversation showed, relative to the workspace.
const SHOTS = `${STATE_DIR}/records/artifacts/browser`;

// A workspace with pictures a conversation showed.
const workspace = async (): Promise<string> => {
    const dir = await mkdtemp(join(tmpdir(), "share-workspace-"));
    await mkdir(join(dir, SHOTS), { recursive: true });
    await writeFile(join(dir, `${SHOTS}/after.png`), "PNG-BYTES");
    return dir;
};

const picture = async (root: string, source: string, filter?: PictureFilter): Promise<string | undefined> =>
    (await sharedPictureBytes(root, { source, published: "files/1.png" }, filter))?.toString("utf8");
const page = (root: string, source: string): Promise<string | undefined> => sharedPageText(root, { source, published: "files/page-1.html" });

it("carries a picture from the records and from an ordinary workspace folder", async () => {
    const root = await workspace();
    await mkdir(join(root, "docs"));
    await writeFile(join(root, "docs/chart.png"), "CHART-BYTES");
    expect(await picture(root, `${SHOTS}/after.png`)).toBe("PNG-BYTES");
    expect(await picture(root, "docs/chart.png")).toBe("CHART-BYTES");
});

// While the privacy shield is on, what is shared of a picture is what the shield made of it: painted over, or nothing at
// all where it could not be read.
it("carries a picture as the shield answers for it, and not at all where it answers nothing", async () => {
    const root = await workspace();
    await writeFile(join(root, `${SHOTS}/unreadable.png`), "NOT-AN-IMAGE");
    const painted: PictureFilter = async (bytes) => (bytes.toString("utf8") === "PNG-BYTES" ? Buffer.from("PAINTED") : undefined);
    expect(await picture(root, `${SHOTS}/after.png`, painted)).toBe("PAINTED");
    expect(await picture(root, `${SHOTS}/unreadable.png`, painted)).toBeUndefined();
});

// Skipped rather than failing the share; the card then draws the picture's path as text.
it("never carries a picture from outside the workspace", async () => {
    expect(await picture(await workspace(), "../../etc/hosts.png")).toBeUndefined();
});

// The source is the agent's choice, named in a transcript: a picture beside the vault, or one reached through a folder
// that links into it or out of /work, must stay where it is. Only the records a conversation's pictures and pages live in
// are readable inside the control plane.
it("never carries anything from the control plane outside the records, nor through a symlinked folder", async () => {
    const root = await workspace();
    const vault = join(root, STATE_DIR, "secrets/auth");
    await mkdir(vault, { recursive: true });
    await writeFile(join(vault, "token.png"), "VAULT-BYTES");
    await writeFile(join(vault, "page.html"), "<p>vault</p>");
    const outside = await mkdtemp(join(tmpdir(), "share-outside-"));
    await writeFile(join(outside, "host.png"), "HOST-BYTES");
    await mkdir(join(root, "notes"));
    await symlink(vault, join(root, "notes/k"));
    await symlink(outside, join(root, "notes/out"));
    // A link inside the records themselves, leading into the vault.
    await symlink(vault, join(root, SHOTS, "k"));
    for (const source of [`${STATE_DIR}/secrets/auth/token.png`, "notes/k/token.png", "notes/out/host.png", `${SHOTS}/k/token.png`]) {
        expect(await picture(root, source)).toBeUndefined();
    }
    for (const source of ["notes/k/page.html", `${STATE_DIR}/secrets/auth/page.html`]) {
        expect(await page(root, source)).toBeUndefined();
    }
});

it("never carries a credential or unrelated document disguised as an image or a page", async () => {
    const root = await workspace();
    await writeFile(join(root, ".env"), "private");
    await writeFile(join(root, "ledger.txt"), "private");
    await symlink(".env", join(root, "logo.png"));
    await symlink("ledger.txt", join(root, "chart.png"));
    await symlink("ledger.txt", join(root, "page.html"));
    expect([await picture(root, "logo.png"), await picture(root, "chart.png"), await page(root, "page.html")]).toEqual([undefined, undefined, undefined]);
});
