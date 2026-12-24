import { realpath } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { publishedPage } from "@intentic/sandbox-contract/text/pages";
import { blockByName } from "../public/public-files.js";
import { stateRelPath } from "../state-paths.js";
import { readRegularFile } from "../store/plain-files/regular-file.js";
import { resolveRealWithin, resolveWithin, resolveWorkspacePath } from "../workspace/files/workspace-files-paths.js";
import { isPicture, redactSecrets, type SharePage, type SharePicture } from "./share-payload.js";

// WHERE WHAT A SHARE CARRIES COMES FROM: which files of the workspace a link may copy (share-links-snapshot.ts), and the
// bytes of the pictures and pages a conversation showed, as they leave.

// Per-file cap: generous for a screenshot or a page, low enough a huge `Read` result can't become a download mirror.
const MAX_SHOWN_BYTES = 25 * 1024 * 1024;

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

// What is shared of a picture's bytes, or undefined to share nothing of it: the privacy shield's painted copy while it is
// on.
export type PictureFilter = (bytes: Buffer) => Promise<Buffer | undefined>;

// What a share carries of one picture, or undefined for nothing: one that cannot be found, read or is withheld by the
// filter is skipped, not failed; the card then draws the picture's path as text.
export const sharedPictureBytes = async (workspaceRoot: string, picture: SharePicture, filter?: PictureFilter): Promise<Buffer | undefined> => {
    const source = await attachmentSource(workspaceRoot, picture.source);
    if (source === undefined || !isPicture(source)) {
        return undefined;
    }
    // Read through one descriptor that must still be a regular file inside where the source resolved: the name could be
    // swapped for a link out of the workspace between resolving it and copying, and this copy is public.
    // allow(silent-catch): a picture that cannot be read is skipped, as one that cannot be copied always was.
    const read = await readRegularFile(source, { follow: false, roots: [source], maxBytes: MAX_SHOWN_BYTES }).catch(() => undefined);
    if (read === undefined) {
        return undefined;
    }
    return filter === undefined ? read.bytes : await filter(read.bytes);
};

// What a share carries of one page the agent showed: masked like every string of the share and sealed off the network, or
// undefined when it cannot be read.
export const sharedPageText = async (workspaceRoot: string, page: SharePage): Promise<string | undefined> => {
    const source = await attachmentSource(workspaceRoot, page.source);
    if (source === undefined || !/\.html?$/iu.test(source)) {
        return undefined;
    }
    // Read through one descriptor, as a picture is (sharedPictureBytes).
    // allow(silent-catch): a page that cannot be read is left out of the share, and its row draws nothing where it stood.
    const read = await readRegularFile(source, { follow: false, roots: [source], maxBytes: MAX_SHOWN_BYTES }).catch(() => undefined);
    return read === undefined ? undefined : publishedPage(redactSecrets(read.bytes.toString("utf8")));
};
