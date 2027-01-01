import type { Dirent } from "node:fs";
import { readdir, realpath, stat } from "node:fs/promises";
import { basename, join, relative, sep } from "node:path";
import { SHARE_FILES_MAX } from "@intentic/api-contract/ingress";
import { SHARE_CONVERSATION_ENTRY, type ShareLinkSource } from "@intentic/sandbox-contract/schemas/share-link";
import type { SharePayload } from "@intentic/sandbox-contract/events/transcript";
import { undefinedIfMissing } from "@intentic/base/errors";
import { compileGitignore, createIgnoreScope, type IgnoreScope } from "@intentic/workspace-ignore";
import type { Services } from "../composition.js";
import { redactStrings } from "../privacy/privacy-shield.js";
import { BLOCK_REASON, blockByContent, blockByName, contentTypeOf } from "../public/public-files.js";
import { stateRelPath } from "../state-paths.js";
import { pickTurns } from "@intentic/sandbox-contract/share/turns";
import { readDirents } from "../workspace/files/dir-reads.js";
import { isUnder } from "../workspace/files/workspace-files-paths.js";
import { nothingToShare, redactSecrets, shareTranscript } from "./share-payload.js";
import { sharedPageText, sharedPictureBytes, shareSource } from "./share-sources.js";

// WHAT A LINK COPIES, taken before anything is sealed or sent: a file is itself; a folder is its files, less what the
// workspace ignores (its .gitignore files, node_modules, .git and the rest of @intentic/workspace-ignore's list) and what
// the public outbox refuses to serve (hidden names, credential names and contents: public/public-files.ts); a conversation
// is what a stranger may read of it (share-payload.ts), as `conversation.json` with its pictures and pages under `files/`.
// Paths resolve as shareSource resolves a picture (share-sources.ts): inside the workspace or the agent's records, never
// through a link that leads out of them, never the vault.

// One file of the copy: on disk, read through one descriptor when it is sealed (share-links-seal.ts), or made here.
export type SnapshotFile =
    | {
          readonly from: "disk";
          readonly path: string;
          readonly type: string;
          readonly size: number;
          // Where it really is. Its descriptor must still name this exact file when opened.
          readonly real: string;
      }
    | { readonly from: "bytes"; readonly path: string; readonly type: string; readonly bytes: Uint8Array };

export interface Snapshot {
    readonly kind: ShareLinkSource["kind"];
    readonly entry: string;
    readonly files: readonly SnapshotFile[];
}

// Why a source cannot be shared, in a sentence for the person or agent who asked.
export class SnapshotRefusal extends Error {
    constructor(
        message: string,
        readonly missing = false,
    ) {
        super(message);
        this.name = "SnapshotRefusal";
    }
}

export type SnapshotDeps = Pick<Services, "agents" | "transcripts" | "privacyShield"> & { readonly workspaceRoot: string };

export const sizeOf = (file: SnapshotFile): number => (file.from === "disk" ? file.size : file.bytes.length);

// The file or folder a path names, resolved as a shared picture is; a refusal for anything else.
const resolveSource = async (workspaceRoot: string, path: string): Promise<{ readonly real: string; readonly isDirectory: boolean; readonly workspaceRel: string }> => {
    const real = await shareSource(workspaceRoot, path);
    if (real === undefined) {
        throw new SnapshotRefusal(
            `"${path}" cannot be shared: only what is in the workspace or the agent's records (.intentic/records/artifacts/) can, and never through a link that leads out of them`,
        );
    }
    const info = await stat(real).catch(undefinedIfMissing);
    if (info === undefined) {
        throw new SnapshotRefusal(`"${path}" does not exist`, true);
    }
    const workspaceRel = relative(await realpath(workspaceRoot), real).split(sep).join("/");
    const artifacts = `${stateRelPath(".intentic/records/artifacts/")}/`;
    const visible = workspaceRel.startsWith(artifacts) ? workspaceRel.slice(artifacts.length) : workspaceRel;
    if (blockByName(visible) === "hidden") {
        throw new SnapshotRefusal(`"${path}" cannot be shared: ${BLOCK_REASON.hidden}`);
    }
    return { real, isDirectory: info.isDirectory(), workspaceRel };
};

// A file the outbox would refuse to serve, by its name or its first bytes: the reason, or undefined to share it.
const refusalOf = async (shareRel: string, real: string, type: string): Promise<string | undefined> => {
    const named = blockByName(shareRel);
    if (named !== undefined) {
        return BLOCK_REASON[named];
    }
    const sniffed = await blockByContent(real, type);
    if (sniffed === "gone") {
        return "it is gone";
    }
    return sniffed === undefined ? undefined : BLOCK_REASON[sniffed];
};

const fileSnapshot = async (workspaceRoot: string, path: string): Promise<Snapshot> => {
    const { real, isDirectory } = await resolveSource(workspaceRoot, path);
    if (isDirectory) {
        throw new SnapshotRefusal(`"${path}" is a folder: share it as a folder`);
    }
    const info = await stat(real);
    if (!info.isFile()) {
        throw new SnapshotRefusal(`"${path}" is not a regular file`);
    }
    const name = basename(real);
    const { type } = contentTypeOf(name);
    const refused = await refusalOf(name, real, type);
    if (refused !== undefined) {
        throw new SnapshotRefusal(`"${path}" is not shared: ${refused}`);
    }
    return { kind: "file", entry: name, files: [{ from: "disk", path: name, type, size: info.size, real }] };
};

const byName = (left: Dirent, right: Dirent): number => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0);

const tooMany = (path: string): SnapshotRefusal =>
    new SnapshotRefusal(`"${path}" holds more than ${SHARE_FILES_MAX} files that would be shared; a link carries at most ${SHARE_FILES_MAX}, so share a smaller folder`);

// One entry of a folder that is not a folder, as the copy takes it: the file, or undefined to leave it out. A link is
// shared as the file it names, only when that is a regular file inside the shared folder; a linked folder never, so a walk
// cannot loop or leave.
const entryFile = async (root: string, scope: IgnoreScope, abs: string, entry: Dirent, inShare: string, inWorkspace: string): Promise<SnapshotFile | undefined> => {
    // a dangling or looping link names no file, and is left out of the copy like any other.
    const real = entry.isFile() ? abs : entry.isSymbolicLink() ? await realpath(abs).catch(() => undefined) : undefined;
    if (real === undefined || isUnder(root, real) === undefined || scope.isIgnored(entry.name, inWorkspace, false)) {
        return undefined;
    }
    // a file gone between the listing and the look is left out, as one never there.
    const info = await stat(real).catch(() => undefined);
    if (info === undefined || !info.isFile()) {
        return undefined;
    }
    const { type } = contentTypeOf(entry.name);
    return (await refusalOf(inShare, real, type)) === undefined ? { from: "disk", path: inShare, type, size: info.size, real } : undefined;
};

const under = (parent: string, name: string): string => (parent === "" ? name : `${parent}/${name}`);

// Whether a .gitignore rule of the folder at `base` leaves out everything in `folder` (`dist/`, `dist/*`), rather than
// some of it (`*.log`): it does when it leaves out a file nobody would name in a rule.
const coversFolder = (rule: string, base: string, folder: string): boolean =>
    compileGitignore(rule).ignores(`${base === "" ? folder : folder.slice(base.length + 1)}/any file at all`);

// The .gitignore rules of every folder above the shared one, which hold inside it too. `picked` leaves out the ones that
// cover it whole.
const rulesAbove = async (workspaceRoot: string, folder: string, picked: boolean): Promise<IgnoreScope> => {
    let scope = createIgnoreScope();
    let base = "";
    for (const name of folder.split("/")) {
        const rules = (await readDirents(join(workspaceRoot, base)))?.gitignore?.split(/\r?\n/u);
        const above = base;
        scope = scope.layer(base, rules?.filter((rule) => !picked || !coversFolder(rule, above, folder)).join("\n"));
        base = under(base, name);
    }
    return scope;
};

// A folder's files as a link carries them, under the rules above it.
const folderFiles = async (root: string, workspaceRel: string, path: string, above: IgnoreScope): Promise<readonly SnapshotFile[]> => {
    const candidates: SnapshotFile[] = [];
    const visit = async (dir: string, shareRel: string, parentScope: IgnoreScope): Promise<void> => {
        const scope = await parentScope.descend(dir, shareRel === "" ? workspaceRel : `${workspaceRel}/${shareRel}`);
        // a folder that cannot be listed shares nothing of itself, as one the walk cannot reach.
        const entries = (await readdir(dir, { withFileTypes: true }).catch(() => [])).toSorted(byName);
        // Hidden names are never shared (the outbox's rule), .git and .env among them.
        for (const entry of entries.filter((each) => !each.name.startsWith("."))) {
            const inShare = under(shareRel, entry.name);
            const inWorkspace = `${workspaceRel}/${inShare}`;
            if (entry.isDirectory()) {
                if (!scope.isIgnored(entry.name, inWorkspace, true)) {
                    await visit(join(dir, entry.name), inShare, scope);
                }
                continue;
            }
            const file = await entryFile(root, scope, join(dir, entry.name), entry, inShare, inWorkspace);
            if (file !== undefined && candidates.push(file) > SHARE_FILES_MAX) {
                throw tooMany(path);
            }
        }
    };
    await visit(root, "", above);
    // A symlink can only duplicate an included regular file. Its name must not hide an ignored target,
    // a credential name or a text file whose contents would be refused under its real type.
    const included = new Set(candidates.map((file) => join(root, file.path)));
    return candidates.filter((file) => file.from === "disk" && included.has(file.real));
};

const folderSnapshot = async (workspaceRoot: string, path: string): Promise<Snapshot> => {
    const { real: root, isDirectory, workspaceRel } = await resolveSource(workspaceRoot, path);
    if (!isDirectory) {
        throw new SnapshotRefusal(`"${path}" is a file: share it as a file`);
    }
    const kept = await folderFiles(root, workspaceRel, path, await rulesAbove(workspaceRoot, workspaceRel, false));
    // A folder ignored as a whole, as a built site and the agent's records are, is shared because somebody picked it: only
    // the rules that cover all of it are set aside, so what else is ignored in it still stays out.
    const files = kept.length > 0 ? kept : await folderFiles(root, workspaceRel, path, await rulesAbove(workspaceRoot, workspaceRel, true));
    const first = files[0];
    if (first === undefined) {
        throw new SnapshotRefusal(`"${path}" holds no file that can be shared`);
    }
    const entry = files.some((file) => file.path === "index.html") ? "index.html" : first.path;
    return { kind: "folder", entry, files };
};

// A conversation leaves this machine whole: the turns picked, if any, their words at the chosen detail, every string
// masked for credentials and, while the privacy shield is on, for personal data, as a native push notification's is, its
// pictures painted over the same way (or left out where they cannot be read) and no file name with them; then its
// pictures and pages beside it.
const conversationSnapshot = async (
    deps: SnapshotDeps,
    source: Extract<ShareLinkSource, { kind: "conversation" }>,
    title: string,
    now: number,
): Promise<Snapshot> => {
    const agent = deps.agents.entry(source.conversationId);
    if (agent === undefined) {
        throw new SnapshotRefusal("unknown conversation", true);
    }
    const shielded = (await deps.privacyShield.policy()).mode === "on";
    const { messages, pictures, pages } = shareTranscript(pickTurns(await deps.transcripts.read(agent), source.turns), source.detail, { keepNames: !shielded });
    if (messages.length === 0) {
        throw new SnapshotRefusal(nothingToShare(source.turns));
    }
    const redact = deps.privacyShield.redactForDisplay;
    const payload: SharePayload = {
        title: await redact(redactSecrets(title)),
        sharedAt: now,
        detail: source.detail,
        read: true,
        // SAFETY: redactStrings returns the same shape it was given, only its strings changed.
        messages: (await redactStrings(messages, redact)) as typeof messages,
    };
    const files: SnapshotFile[] = [
        { from: "bytes", path: SHARE_CONVERSATION_ENTRY, type: "application/json; charset=utf-8", bytes: Buffer.from(JSON.stringify(payload)) },
    ];
    const filter = shielded ? deps.privacyShield.redactPictureForDisplay : undefined;
    for (const picture of pictures) {
        const bytes = await sharedPictureBytes(deps.workspaceRoot, picture, filter);
        if (bytes !== undefined) {
            files.push({ from: "bytes", path: picture.published, type: contentTypeOf(picture.published).type, bytes });
        }
    }
    for (const page of pages) {
        const text = await sharedPageText(deps.workspaceRoot, page);
        if (text !== undefined) {
            files.push({ from: "bytes", path: page.published, type: contentTypeOf(page.published).type, bytes: Buffer.from(text) });
        }
    }
    return { kind: "conversation", entry: SHARE_CONVERSATION_ENTRY, files };
};

// Takes the copy a link will carry, or refuses with a sentence; reads nothing past a file's first bytes.
export const takeSnapshot = async (deps: SnapshotDeps, source: ShareLinkSource, title: string, now: number): Promise<Snapshot> => {
    if (source.kind === "file") {
        return fileSnapshot(deps.workspaceRoot, source.path);
    }
    if (source.kind === "folder") {
        return folderSnapshot(deps.workspaceRoot, source.path);
    }
    return conversationSnapshot(deps, source, title, now);
};
