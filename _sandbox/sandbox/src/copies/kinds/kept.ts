import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { undefinedIfMissing } from "@intentic/base/errors";
import { writeFileAtomic } from "@intentic/base/fs";
import { z } from "zod";
import type { Services } from "../../composition.js";
import type { Placing } from "../kind.js";

/* WHAT STOOD HERE BEFORE AN ITEM WAS PLACED, for its undo. Written once, before anything is replaced, so a placing run
   again after a crash still finds the first answer and not its own half-done work. It can hold a secret's old value or a
   connection's old key, so the file is sealed under a key made from the one this sandbox keeps beside its secrets
   (secrets/marks/secret-marks.ts): the copy's folder on the history volume says nothing by itself. The undo payload in the
   job is only the file's name. */

export type KeptDeps = Pick<Services, "secretMarks">;

const UndoSchema = z.object({ kept: z.string().min(1) });
export type KeptUndo = z.infer<typeof UndoSchema>;

const IV_BYTES = 12;
const TAG_BYTES = 16;

// A name no stored secret can have, so no mark anyone may ask for is ever this key.
const KEY_NAME = "copies: what was here before";

const keyFor = async (deps: KeptDeps, id: string): Promise<Buffer> =>
    createHash("sha256")
        .update((await deps.secretMarks.marker())(KEY_NAME, id))
        .digest();

const seal = (key: Buffer, text: string): Buffer => {
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    const data = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), data]);
};

const unseal = (key: Buffer, sealed: Buffer): string => {
    const decipher = createDecipheriv("aes-256-gcm", key, sealed.subarray(0, IV_BYTES));
    decipher.setAuthTag(sealed.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
    return Buffer.concat([decipher.update(sealed.subarray(IV_BYTES + TAG_BYTES)), decipher.final()]).toString("utf8");
};

export interface Kept<T> {
    /** What stood here before this placing began: read now the first time, and from the file on every later run. */
    readonly before: (placing: Pick<Placing, "id" | "keep">, read: () => Promise<T>) => Promise<{ readonly was: T; readonly undo: KeptUndo }>;
    /** The same, for the undo. */
    readonly open: (id: string, undo: unknown) => Promise<T>;
}

export const keptAs = <T>(deps: KeptDeps, schema: z.ZodType<T>): Kept<T> => {
    const read = async (id: string, path: string): Promise<T | undefined> => {
        const sealed = await readFile(path).catch(undefinedIfMissing);
        return sealed === undefined ? undefined : schema.parse(JSON.parse(unseal(await keyFor(deps, id), sealed)));
    };
    return {
        before: async ({ id, keep }, now) => {
            const path = join(await keep("history"), `${createHash("sha256").update(id).digest("hex").slice(0, 24)}.before`);
            const earlier = await read(id, path);
            if (earlier !== undefined) {
                return { was: earlier, undo: { kept: path } };
            }
            const was = await now();
            await writeFileAtomic(path, seal(await keyFor(deps, id), JSON.stringify(was)), 0o600, { durable: true });
            return { was, undo: { kept: path } };
        },
        open: async (id, undo) => {
            const was = await read(id, UndoSchema.parse(undo).kept);
            if (was === undefined) {
                throw new Error("What was here before is no longer kept, so it cannot be put back.");
            }
            return was;
        },
    };
};
