import { join } from "node:path";
import { z } from "zod";
import { defineDocument } from "../../../store/evolution/documents.js";
import { opt } from "../../../opt.js";
import { openDocument } from "../../../store/open-document.js";
import type { Placement, Since } from "./thread-host.js";

/* WHAT HAD TO LEAVE THE THREAD THE EXTENSIONS SHARE, AND WHAT IS SWITCHED OFF, kept across restarts until its code
 * changes: a fault of its code is there again after every start, and finding it costs the others an outage each time. */

const SinceSchema = z.object({ at: z.number(), why: z.string() });

const HomesSchema = z.object({
    // An extension's backend by the extension's id, one of its processes by its service key.
    homes: z.record(
        z.string(),
        z.object({
            // The code it was seen with; under any other it starts as if nothing had happened.
            code: z.string(),
            home: z.enum(["thread", "process"]),
            movedOut: SinceSchema.optional(),
            off: SinceSchema.optional(),
        }),
    ),
});

export type ExtensionHomes = Readonly<Record<string, Placement & { readonly code: string }>>;

export const extensionHomesDocument = defineDocument({
    root: "history",
    path: "extension-homes.json",
    // The same code fails the same way wherever it runs, and starting it again is one press.
    portability: "carry",
    schema: HomesSchema,
});

const homesAt = (historyRoot: string) => openDocument(extensionHomesDocument, join(historyRoot, extensionHomesDocument.path), { fallback: () => ({ homes: {} }) });

export const readExtensionHomes = async (historyRoot: string): Promise<ExtensionHomes> => (await homesAt(historyRoot).read()).homes;

const sinceOf = (since: Since | undefined) => (since === undefined ? undefined : { at: since.at, why: since.why });

export const keepExtensionHomes = async (historyRoot: string, homes: ExtensionHomes): Promise<void> => {
    await homesAt(historyRoot).update(() => ({
        homes: Object.fromEntries(
            Object.entries(homes).map(([id, { code, home, movedOut, off }]) => [id, { code, home, ...opt("movedOut", sinceOf(movedOut)), ...opt("off", sinceOf(off)) }]),
        ),
    }));
};
