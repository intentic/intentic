import { cp, mkdir, readdir, rm, rmdir, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import { undefinedIfMissing } from "@intentic/base/errors";
import { publicContract } from "@intentic/sandbox-contract/contracts/public.contract";
import { SHARE_DIR } from "@intentic/sandbox-contract/share-paths";
import { isPublicPath, toRelPath } from "@intentic/workspace-ignore";
import { implement, ORPCError } from "@orpc/server";
import type { Services } from "../composition.js";
import type { OrpcContext } from "../app-env.js";
import { isUnder, realPathOf, resolveRealWithin, resolveWorkspacePath } from "../workspace/files/workspace-files-paths.js";
import { BLOCK_REASON, blockByName, listPublicFiles, publicRoot } from "./public-files.js";
import { publicAddressOf } from "../env.config.js";

// The /public routes: the owner's authenticated view of the outbox; `list` reports every file with its URL or its
// refusal reason, while the serve path answers every refusal with the same 404. `publish` copies rather than moves, so
// republishing a path overwrites and existing links keep working.

export type PublicRoutesDeps = Pick<Services, "config" | "workspace">;

// Percent-encodes each path segment separately, not the whole path.
const fileUrl = (base: string | undefined, path: string): string | undefined =>
    base === undefined ? undefined : `${base}/${path.split("/").map(encodeURIComponent).join("/")}`;

export const createPublicRoutes = (services: PublicRoutesDeps) => {
    const i = implement(publicContract).$context<OrpcContext>();
    const { outboxUrl: base } = publicAddressOf(services.config);
    const root = publicRoot(services.workspace.root);

    return {
        list: i.list.handler(async () => ({
            ...(base === undefined ? {} : { url: base }),
            // A conversation shared as a page before 1.470.0 is listed and withdrawn as the shared link it became
            // (share-links/share-old-pages.ts), not here.
            files: (await listPublicFiles(root))
                .filter((entry) => !entry.path.startsWith(`${SHARE_DIR}/`))
                .map((entry) => {
                    const file = { path: entry.path, size: entry.size, modifiedAt: entry.modifiedAt };
                    // A blocked file omits its URL rather than link to a guaranteed 404.
                    if (entry.blocked !== undefined) {
                        return Object.assign(file, { blocked: BLOCK_REASON[entry.blocked] });
                    }
                    const url = fileUrl(base, entry.path);
                    return url === undefined ? file : Object.assign(file, { url });
                }),
        })),

        publish: i.publish.handler(async ({ input }) => {
            // Asked lexically and on disk: a folder linking into .intentic/ would otherwise copy the vault's bytes into
            // the outbox while its path names an ordinary file.
            const resolved = await resolveWorkspacePath(services.workspace.root, input.path);
            if (resolved.kind === "outside") {
                throw new ORPCError("BAD_REQUEST", { message: `"${input.path}" is not a path inside the workspace` });
            }
            // The control plane holds identity, provider tokens and private state and can never be published.
            if (resolved.kind === "controlPlane") {
                throw new ORPCError("FORBIDDEN", { message: `"${input.path}" is sandbox-private state and can never be published` });
            }
            const source = resolved.path;
            if (isPublicPath(toRelPath(services.workspace.root, source)) || isPublicPath(resolved.realRel)) {
                throw new ORPCError("BAD_REQUEST", { message: `"${input.path}" is already published` });
            }
            const stats = await stat(resolved.real).catch(undefinedIfMissing);
            if (stats === undefined) {
                throw new ORPCError("NOT_FOUND", { message: `"${input.path}" does not exist` });
            }
            const name = basename(source);
            // SHARE_DIR is reserved for those pages; publishing over it would hide files from this list.
            if (name === SHARE_DIR) {
                throw new ORPCError("BAD_REQUEST", { message: `"${SHARE_DIR}" is kept for shared conversations, rename it first` });
            }
            // Rejects up front what the serve path would refuse anyway, instead of failing silently for a later
            // recipient.
            const blocked = blockByName(name);
            if (blocked !== undefined) {
                throw new ORPCError("BAD_REQUEST", { message: `"${name}" can't be published, ${BLOCK_REASON[blocked]}` });
            }
            await mkdir(root, { recursive: true });
            // Copied from where it really is, the path just checked, so a published link is its bytes rather than a
            // link the serve path would refuse.
            await cp(resolved.real, join(root, name), { recursive: true, force: true });
            return { path: name, ...(fileUrl(base, name) === undefined ? {} : { url: fileUrl(base, name)! }) };
        }),

        unpublish: i.unpublish.handler(async ({ input }) => {
            // The entry itself, not what it may link to: rm takes a link and leaves its target, but a linked folder on
            // the way would carry the removal out of the outbox.
            const resolved = await resolveRealWithin(root, input.path, { entry: true });
            if (resolved === undefined) {
                throw new ORPCError("BAD_REQUEST", { message: `"${input.path}" is not a published path` });
            }
            // Compares where rm really lands; those pages are withdrawn with their link, not here.
            const shares = await realPathOf(join(root, SHARE_DIR));
            if (isUnder(shares, resolved.real) !== undefined) {
                throw new ORPCError("BAD_REQUEST", { message: "a shared conversation is withdrawn with its shared link, by Stop sharing" });
            }
            await rm(resolved.real, { recursive: true, force: true });
            // Emptying the outbox turns publishing off; a failed cleanup self-heals on the next unpublish.
            const remaining = await readdir(root).catch(() => ["keep"]);
            if (remaining.length === 0) {
                await rmdir(root).catch(() => undefined);
            }
            return { ok: true } as const;
        }),
    };
};
