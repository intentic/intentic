import { createHash, randomUUID } from "node:crypto";
import { constants, link, mkdir, open, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { renameOver, stagingOf, writeFileAtomic } from "@intentic/base/fs";
import sharp from "sharp";
import { z } from "zod";
import type { Picture, Reformat } from "../../filing/reformat.js";
import { statePath } from "../../state-paths.js";

// Encoded files can be much larger than the inputs. Bound both, and read only regular files, including on the PC mount.
const MAX_BYTES = 32 * 1024 * 1024;
const LIMITS = { limitInputPixels: 32_000_000, failOn: "warning" } as const;

const bytesOf = async (path: string): Promise<Buffer> => {
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
        const info = await file.stat();
        if (!info.isFile() || info.size === 0 || info.size > MAX_BYTES) {
            throw new Error("Not a still image within the size limit.");
        }
        const bytes = Buffer.alloc(info.size + 1);
        const { bytesRead } = await file.read(bytes, 0, bytes.length, 0);
        if (bytesRead !== info.size) {
            throw new Error("File changed while reading.");
        }
        return bytes.subarray(0, info.size);
    } finally {
        await file.close();
    }
};

const digest = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");

/** Only supported still images with matching headers. Some PNG readers silently return the first frame of an APNG. */
export const pictureOf = async (file: string, ext: string): Promise<Picture | undefined> => {
    const bytes = await bytesOf(file);
    const meta = await sharp(bytes, LIMITS).metadata();
    const format = meta.format === "heif" && meta.compression === "av1" ? "avif" : meta.format;
    if ((meta.pages ?? 1) !== 1 || format !== (ext === "jpg" ? "jpeg" : ext) || (format === "png" && bytes.includes("acTL"))) {
        return undefined;
    }
    if (format !== "jpeg" && format !== "png" && format !== "webp" && format !== "avif") {
        return undefined;
    }
    return {
        format,
        width: meta.autoOrient.width,
        alpha: meta.hasAlpha,
        metadata: Boolean(meta.exif || meta.xmp || meta.iptc || meta.icc || meta.comments?.length),
        digest: digest(bytes),
    };
};

export const OriginalSchema = z.object({
    name: z.string(),
    // A rename alone needs no second copy. Encoded originals are private to the sandbox, beside its arrival ledger.
    copy: z.object({ id: z.uuid(), input: z.string(), output: z.string() }).optional(),
});
type Original = z.infer<typeof OriginalSchema>;
const keptAt = (root: string, id: string): string => statePath(root, ".intentic/local/browser/", "_originals", id);
export const discardCopy = async (root: string, original?: Original): Promise<void> => {
    if (original?.copy !== undefined) {
        await rm(keptAt(root, original.copy.id), { force: true });
    }
};

// Check for edits after staging. A new path needs an exclusive link, only a verified in-place restore can replace a file.
const put = async (file: string, bytes: Buffer, replacing?: { path: string; digest: string }): Promise<void> => {
    const temp = stagingOf(file);
    try {
        await writeFile(temp, bytes, { flag: "wx" });
        if (replacing && digest(await bytesOf(replacing.path)) !== replacing.digest) {
            throw new Error("The file changed during restoration.");
        }
        if (replacing?.path === file) {
            await renameOver(temp, file);
        } else {
            await link(temp, file);
        }
    } finally {
        await rm(temp, { force: true }).catch(() => undefined);
    }
};

/** Save the exact input before publishing the rendition. On failure the source remains available to ordinary filing. */
export const encodeImage = async (root: string, file: string, target: string, name: string, plan: NonNullable<Reformat["image"]>) => {
    const input = await bytesOf(file);
    if (digest(input) !== plan.digest) {
        return undefined;
    }
    const image = sharp(input, LIMITS).autoOrient().timeout({ seconds: 8 });
    if (plan.width !== undefined) {
        image.resize({ width: plan.width, withoutEnlargement: true });
    }
    if (!plan.strip) {
        image.keepMetadata();
    }
    const output = await image.toFormat(plan.format).toBuffer();
    if (output.length > MAX_BYTES || output.equals(input)) {
        return undefined;
    }
    const original = { name, copy: { id: randomUUID(), input: plan.digest, output: digest(output) } };
    const path = keptAt(root, original.copy.id);
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    try {
        await writeFileAtomic(path, input, 0o600, { durable: true });
        await put(target, output);
        // The PC can replace a download while an encoder is running. Leave a new file alone.
        const finish = async (): Promise<void> => {
            if (digest(await bytesOf(file)) === plan.digest) {
                await rm(file);
            }
        };
        return { original, size: output.length, finish };
    } catch (error) {
        await discardCopy(root, original).catch(() => undefined);
        throw error;
    }
};

/** An edit, a missing copy or a replaced file cancels restoration. Never overwrite somebody's work. */
export const restoreImage = async (root: string, from: string, to: string, copy: NonNullable<Original["copy"]>): Promise<number | undefined> => {
    const original = await bytesOf(keptAt(root, copy.id));
    if (digest(original) !== copy.input) {
        return undefined;
    }
    await put(to, original, { path: from, digest: copy.output });
    if (from !== to) {
        await rm(from);
    }
    return original.length;
};
