import { mkdir, readdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { SEND_FILE_BYTES_MAX, SEND_UPLOAD_PART_BYTES } from "@intentic/sandbox-contract/schemas/sends";
import type { Context } from "hono";
import type { AppEnv } from "../app-env.js";
import type { Services } from "../composition.js";
import { defineRawRoutes } from "../http/raw-route-server.js";
import { statePath } from "../state-paths.js";
import { leavesRoom } from "../store/disk-room.js";
import { UploadTooLargeError, writeWorkspaceFileStream } from "../workspace/files/workspace-files-upload.js";
import { sentPartOf } from "../webext/sent-download.js";

// FILES PUT HERE FOR ONE SEND: what a person picks on the computer in front of them and sends on from here, a contact's
// message being the one way to it. They come in parts, as every large upload does, are kept out of the workspace's sight,
// and go once their send has them; one nothing was sent with goes a day later.

const LEFT_BEHIND_MS = 24 * 60 * 60_000;

const folderOf = (root: string): string => statePath(root, ".intentic/local/browser/", "sends.staged");
const pathOf = (root: string, upload: string): string => join(folderOf(root), upload);

export const uploadedFile = async (root: string, upload: string): Promise<{ readonly path: string; readonly size: number } | undefined> => {
    const path = pathOf(root, upload);
    // one that never came has no file.
    const info = await stat(path).catch(() => undefined);
    return info === undefined ? undefined : { path, size: info.size };
};

export const dropUpload = async (root: string, upload: string): Promise<void> => rm(pathOf(root, upload), { force: true });

const sweep = async (root: string, now: number): Promise<void> => {
    for (const name of await readdir(folderOf(root))) {
        const held = await uploadedFile(root, name);
        if (held !== undefined && now - (await stat(held.path)).mtimeMs > LEFT_BEHIND_MS) {
            await dropUpload(root, name);
        }
    }
};

/** POST /sends/upload?upload=&offset=&total=: one part of a file, the bytes as the body; answers how much of it is here. */
export const sendUploadRoute =
    (services: Pick<Services, "workspace">) =>
    async (c: Context<AppEnv>): Promise<Response> => {
        const part = sentPartOf({ upload: c.req.query("upload"), offset: c.req.query("offset"), total: c.req.query("total") });
        if (part === undefined) {
            return c.json({ error: "say which file it is a part of, where it goes and how long the file is" }, 400);
        }
        const { root } = services.workspace;
        const { upload, offset, total } = part;
        if (total > SEND_FILE_BYTES_MAX) {
            return c.json({ error: "That file is larger than this sandbox takes." }, 413);
        }
        await mkdir(folderOf(root), { recursive: true });
        if (offset === 0) {
            await sweep(root, Date.now());
            if (!(await leavesRoom(folderOf(root), total))) {
                return c.json({ error: "There is not enough free disk space in this sandbox." }, 413);
            }
            await dropUpload(root, upload);
        } else if (((await uploadedFile(root, upload))?.size ?? 0) < offset) {
            return c.json({ error: "Part of that file did not arrive. Send it again." }, 409);
        }
        try {
            await writeWorkspaceFileStream(
                pathOf(root, upload),
                c.req.raw.body ?? new Blob([]).stream(),
                Math.min(total, offset + SEND_UPLOAD_PART_BYTES),
                offset,
            );
        } catch (error) {
            if (error instanceof UploadTooLargeError) {
                await dropUpload(root, upload);
                return c.json({ error: "More of that file arrived than there is of it. Send it again." }, 409);
            }
            throw error;
        }
        return c.json({ held: (await uploadedFile(root, upload))?.size ?? 0 });
    };

export const sendsRawRoutes = defineRawRoutes((services: Pick<Services, "workspace">) => ({ "POST /sends/upload": sendUploadRoute(services) }));
