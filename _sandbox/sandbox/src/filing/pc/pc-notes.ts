import { constants, open } from "node:fs/promises";
import { join } from "node:path";
import { writeFileAtomic } from "@intentic/base/fs";
import { z } from "zod";

/* WHAT THE PC'S BROWSER AND THIS SANDBOX SAY TO EACH OTHER OF THE PC'S DOWNLOADS (2026-12-29): two hidden notes in the folder
 * they both have (app-state/homes/pc-downloads.ts), so neither has to be running for the other and nothing goes over a
 * network. The browser writes down what it downloaded and what its reader pressed (the desktop app's
 * browser/downloads/filed.rs); this sandbox answers where each file is. A private window's downloads are in neither: they go
 * to another folder, which no sandbox has.
 *
 * Either side takes the other's note for what it is, a stranger's file: never through a link, never past a size, and each
 * note is only ever put in place whole. */

export const ARRIVED_NOTE = ".intentic-arrived.json";
export const FILED_NOTE = ".intentic-filed.json";
const NOTE_BYTES = 512 * 1024;
const NOTED = 200;

const ArrivedSchema = z.object({
    files: z
        .array(
            z.object({
                name: z.string().min(1).max(255),
                // When it began, epoch milliseconds: with its name, what tells it from another.
                at: z.number().int().nonnegative(),
                // The site it is from, and the title of the page it was started on.
                from: z.string().max(255).optional(),
                page: z.string().max(1000).optional(),
                // Where its reader put it by hand: a folder of the workspace, or `downloads` for this one.
                to: z.string().max(1024).optional(),
            }),
        )
        .max(NOTED),
});
export type PcArrival = z.infer<typeof ArrivedSchema>["files"][number];

const FiledSchema = z.object({
    // Whether files that arrive are filed; `offer` while they are not, nobody said no, and there are enough to see what it would do.
    filing: z.enum(["on", "off", "offer"]),
    files: z.array(
        z.object({
            name: z.string(),
            at: z.number(),
            // Where it is in the workspace, once it left the folder.
            path: z.string().optional(),
            // The folder it seems to belong in while it is still here, and whether it would have gone there by itself.
            suggested: z.string().optional(),
            sure: z.literal(true).optional(),
            // The last `to` that was seen to: said again, it is the same press and not another.
            to: z.string().optional(),
        }),
    ),
});
export type PcFiledNote = z.infer<typeof FiledSchema>;
export type PcFiled = PcFiledNote["files"][number];

const read = async <T>(dir: string, name: string, schema: z.ZodType<T>, none: T): Promise<T> => {
    try {
        const file = await open(join(dir, name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        try {
            const info = await file.stat();
            return info.isFile() && info.size <= NOTE_BYTES ? schema.parse(JSON.parse(await file.readFile("utf8"))) : none;
        } finally {
            await file.close();
        }
    } catch {
        // none yet, or nothing this can read: as if nothing was said, until the next one.
        return none;
    }
};

export const readArrived = async (dir: string): Promise<readonly PcArrival[]> => (await read(dir, ARRIVED_NOTE, ArrivedSchema, { files: [] })).files;
export const readFiled = (dir: string): Promise<PcFiledNote> => read(dir, FILED_NOTE, FiledSchema, { filing: "off", files: [] });

// The browser reads it as somebody else than wrote it.
export const writeFiled = (dir: string, note: PcFiledNote): Promise<void> => writeFileAtomic(join(dir, FILED_NOTE), JSON.stringify(note), 0o644);
