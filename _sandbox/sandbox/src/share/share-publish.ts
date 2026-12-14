import { cp, mkdir, readFile, readdir, realpath, rm, rmdir, stat, writeFile } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { publishedPage } from "@intentic/sandbox-contract/text/pages";
import type { SharePayload } from "@intentic/sandbox-contract/events/transcript";
import { SHARE_DIR, SHARE_VIEWER_DIR } from "@intentic/sandbox-contract/share-paths";
import { blockByName, publicRoot } from "../public/public-files.js";
import { stateRelPath } from "../state-paths.js";
import { resolveRealWithin, resolveWithin, resolveWorkspacePath } from "../workspace/files/workspace-files-paths.js";
import { readRegularFile } from "../store/plain-files/regular-file.js";
import { sharePage } from "./share-page.js";
import { isPicture, redactSecrets, type SharePage, type SharePicture } from "./share-payload.js";

// Writes a share into the outbox, the only disk-touching part of sharing. Maintains two things: one shared copy of the
// page's built assets, and a directory per share holding its own page and pictures (tree in share-paths.ts). Assets
// resolve through the package's own export, so this works the same from a dev checkout or the pruned production image.

// Resolves through the package's own export so this works the same in a dev checkout and the pruned production image.
// Called at share time, not boot: a missing bundle fails the first share rather than the whole daemon.
export const viewerDist = (): string => dirname(fileURLToPath(import.meta.resolve("@intentic/share-view/page")));

// Per-picture cap: generous for a screenshot, low enough a huge `Read` result can't become a download mirror.
const MAX_PICTURE_BYTES = 25 * 1024 * 1024;

export const shareRoot = (workspaceRoot: string): string => join(publicRoot(workspaceRoot), SHARE_DIR);
const shareDir = (workspaceRoot: string, id: string): string => join(shareRoot(workspaceRoot), id);

// Copies the viewer's assets once, refreshing only when the daemon carries newer ones (an image upgrade). Compared by
// modification time rather than copied every share, since the built tree runs to hundreds of files.
const ensureViewer = async (workspaceRoot: string, source: string): Promise<void> => {
    const target = join(shareRoot(workspaceRoot), SHARE_VIEWER_DIR);
    const [from, to] = await Promise.all([stat(join(source, "index.html")), stat(join(target, "index.html")).catch(() => undefined)]);
    if (to !== undefined && to.mtimeMs >= from.mtimeMs) {
        return;
    }
    await mkdir(target, { recursive: true });
    await cp(source, target, { recursive: true, force: true });
};

// Where the pictures and pages a conversation showed are kept: the agent's own records (browser captures, generated
// images, attachments, drawn pages), the one part of the control plane a share copies from.
const ARTIFACTS = stateRelPath(".intentic/records/artifacts/");

// Where a transcript-named source really is, or undefined to copy nothing of it. Asked on disk as well as lexically,
// since the path is the agent's choice: anything in the workspace outside the control plane, or anything in the
// records above, and never through a symlinked folder that leads elsewhere (the vault, or out of /work).
export const shareSource = async (workspaceRoot: string, relPath: string): Promise<string | undefined> => {
    const artifacts = join(workspaceRoot, ARTIFACTS);
    const lexical = resolveWithin(workspaceRoot, relPath);
    if (lexical !== undefined && lexical.startsWith(artifacts + sep)) {
        // The artifacts folder itself must not have been redirected into the vault or out of the workspace.
        const found = await resolveRealWithin(artifacts, relative(artifacts, lexical));
        return found?.real.startsWith(join(await realpath(workspaceRoot), ARTIFACTS) + sep) ? found.real : undefined;
    }
    const resolved = await resolveWorkspacePath(workspaceRoot, relPath);
    return resolved.kind === "inside" ? resolved.real : undefined;
};

// Apply the outbox's name checks to the resolved source before giving the attachment its public name.
const attachmentSource = async (workspaceRoot: string, path: string): Promise<string | undefined> => {
    const source = await shareSource(workspaceRoot, path);
    if (source === undefined) {
        return undefined;
    }
    const name = relative(await realpath(workspaceRoot), source).split(sep).join("/");
    const visible = name.startsWith(`${ARTIFACTS}/`) ? name.slice(ARTIFACTS.length + 1) : name;
    return blockByName(visible) === undefined ? source : undefined;
};

// What is published of a picture's bytes, or undefined to publish nothing of it: the privacy shield's painted copy while
// it is on.
export type PictureFilter = (bytes: Buffer) => Promise<Buffer | undefined>;

// Copies pictures out of the workspace, never links: a linked path would ask a recipient's browser for a file only this
// machine can reach. Anything that can't be copied, or that the filter withholds, is skipped, not failed; the card then
// draws the picture's path as text.
const copyPictures = async (workspaceRoot: string, dir: string, pictures: readonly SharePicture[], filter?: PictureFilter): Promise<void> => {
    for (const picture of pictures) {
        const published = await sharedPictureBytes(workspaceRoot, picture, filter);
        if (published !== undefined) {
            const target = join(dir, picture.published);
            await mkdir(dirname(target), { recursive: true });
            await writeFile(target, published);
        }
    }
};

// What a share carries of one picture, or undefined for nothing: one that cannot be found, read or is withheld by the
// filter. A shared link (share-links/) takes the bytes this way too, sealing them where the page copies them.
export const sharedPictureBytes = async (workspaceRoot: string, picture: SharePicture, filter?: PictureFilter): Promise<Buffer | undefined> => {
    const source = await attachmentSource(workspaceRoot, picture.source);
    if (source === undefined || !isPicture(source)) {
        return undefined;
    }
    // Read through one descriptor that must still be a regular file inside where the source resolved: the name could be
    // swapped for a link out of the workspace between resolving it and copying, and this copy is public.
    // allow(silent-catch): a picture that cannot be read is skipped, as one that cannot be copied always was.
    const read = await readRegularFile(source, { follow: false, roots: [source], maxBytes: MAX_PICTURE_BYTES }).catch(() => undefined);
    if (read === undefined) {
        return undefined;
    }
    return filter === undefined ? read.bytes : await filter(read.bytes);
};

// A page is far smaller than any picture cap; one past this is a document, not a reply, and stays out.
const MAX_PAGE_BYTES = 25 * 1024 * 1024;

// Copies the pages the agent showed, masked like every string the share publishes and sealed off the network, each
// saying its height to the shared page around it (publishedPage). One that cannot be read is left out, and its row
// draws nothing where it stood.
const copyPages = async (workspaceRoot: string, dir: string, pages: readonly SharePage[]): Promise<void> => {
    for (const page of pages) {
        const published = await sharedPageText(workspaceRoot, page);
        if (published === undefined) {
            continue;
        }
        const target = join(dir, page.published);
        await mkdir(dirname(target), { recursive: true });
        await writeFile(target, published);
    }
};

// What a share carries of one page, masked and sealed off the network, or undefined when it cannot be read.
export const sharedPageText = async (workspaceRoot: string, page: SharePage): Promise<string | undefined> => {
    const source = await attachmentSource(workspaceRoot, page.source);
    if (source === undefined || !/\.html?$/iu.test(source)) {
        return undefined;
    }
    // Read through one descriptor, as a picture is (sharedPictureBytes).
    // allow(silent-catch): a page that cannot be read is left out of the share, as copyPages says.
    const read = await readRegularFile(source, { follow: false, roots: [source], maxBytes: MAX_PAGE_BYTES }).catch(() => undefined);
    return read === undefined ? undefined : publishedPage(redactSecrets(read.bytes.toString("utf8")));
};

// Writes one share whole; an update is the same write over the same id, with the directory cleared first so a picture
// no longer in the conversation doesn't linger.
export const publishShare = async (
    workspaceRoot: string,
    // Built page directory (`viewerDist()` in the daemon); a parameter so this is testable against a fixture.
    viewer: string,
    id: string,
    payload: SharePayload,
    pictures: readonly SharePicture[],
    filter?: PictureFilter,
    pages: readonly SharePage[] = [],
): Promise<void> => {
    const template = await readFile(join(viewer, "index.html"), "utf8");
    // Built before anything is written, so a template this daemon can't fill leaves the previous share untouched.
    const page = sharePage(template, payload);
    await ensureViewer(workspaceRoot, viewer);
    const dir = shareDir(workspaceRoot, id);
    await rm(dir, { recursive: true, force: true });
    await mkdir(dir, { recursive: true });
    await copyPictures(workspaceRoot, dir, pictures, filter);
    await copyPages(workspaceRoot, dir, pages);
    await writeFile(join(dir, "index.html"), page);
};

// Removes the share directory whole (page and pictures together), then unwinds emptiness upward: the viewer assets go
// once no share needs them, and an outbox with nothing left stops existing. Failures here are swallowed; the share is
// gone either way.
export const unpublishShare = async (workspaceRoot: string, id: string): Promise<void> => {
    await rm(shareDir(workspaceRoot, id), { recursive: true, force: true });
    const root = shareRoot(workspaceRoot);
    const remaining = await readdir(root).catch(() => [SHARE_VIEWER_DIR, "keep"]);
    if (remaining.every((entry) => entry === SHARE_VIEWER_DIR)) {
        await rm(root, { recursive: true, force: true }).catch(() => undefined);
        const outbox = publicRoot(workspaceRoot);
        const left = await readdir(outbox).catch(() => ["keep"]);
        if (left.length === 0) {
            await rmdir(outbox).catch(() => undefined);
        }
    }
};
