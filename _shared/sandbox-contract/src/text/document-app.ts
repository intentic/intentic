import { parseJsonOr } from "@intentic/base/json";
import { z } from "zod";
import { APP_MODULE_MAX_BYTES } from "./app-module.js";
import { AppPartSchema } from "./typed-document.js";

// A TYPED DOCUMENT THAT IS AN APP (2026-12-25): the document, and a WebAssembly module that draws it again as its reader
// presses and fills in what is on it.
//
// The module is given NOTHING. It has no imports, so it can reach no page, no file, no network and no clock: it is a
// function from what happened (`AppEvent`) to what is to be shown (`AppScreen`), each a line of JSON in its own memory. What
// it wants done it asks for in its answer, and the reader's app does it or refuses. It may ask only for what its document
// says it needs (`AppNeed`), each a single file or a single site, and only once its reader allowed that one. What it exports is
// app-module.ts's.

// A path inside the workspace, spelled the one way it can be. Nothing under a name with a dot in front: those hold what
// tools and secrets are kept in (`.git`, `.env`, `.intentic`), which no app has a use for.
const filePath = z
    .string()
    .min(1)
    .max(1024)
    // oxlint-disable-next-line no-control-regex -- a control character has no place in a path a person is asked about
    .refine((path) => !/[\\\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/.test(path), "has characters no path here has")
    .refine((path) => path.split("/").every((name) => name !== "" && !name.startsWith(".")), "is not a plain path inside the workspace");
const site = z
    .string()
    .max(300)
    // A name a person can read: an address's own rules would let "*.example.com" through, which is no site's name.
    .refine(
        (said) => /^https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)+(?::\d+)?$/.test(said) && URL.canParse(said) && new URL(said).origin === said,
        "is not a site: https://example.com, with no path",
    );

/** One thing an app may touch, by name. The list of kinds is closed: what is not on it, no app can do. */
export const AppNeedSchema = z.union([
    z.strictObject({ read: filePath.describe("A text file of the workspace.") }),
    z.strictObject({ write: filePath.describe("A text file of the workspace, written whole. Does not include reading it.") }),
    z.strictObject({
        site: site.describe("A site it may send to and read from, as https://api.example.com. The site must answer other origins (CORS)."),
    }),
]);
export type AppNeed = z.infer<typeof AppNeedSchema>;
export const AppNeedsSchema = z.array(AppNeedSchema).max(12);

/** What a need is kept and compared by. */
export const needKey = (need: AppNeed): string =>
    "read" in need ? `read ${need.read}` : "write" in need ? `write ${need.write}` : `site ${need.site}`;

const askId = z.string().min(1).max(100);
const address = z
    .string()
    .max(4096)
    .refine((said) => URL.canParse(said), "is not an address");
/** What a module asks to have done, answered with an event under the same id. */
export const AppAskSchema = z.union([
    z.strictObject({ id: askId, read: z.string() }),
    z.strictObject({ id: askId, write: z.string(), text: z.string().max(2_000_000) }),
    z.strictObject({ id: askId, get: address }),
    z.strictObject({ id: askId, post: address, body: z.string().max(2_000_000), type: z.string().max(200).optional() }),
]);
export type AppAsk = z.infer<typeof AppAskSchema>;

/** The need that covers `ask`, of those `allowed`; none for anything else, however near it comes. */
export const coveredBy = (ask: AppAsk, allowed: readonly AppNeed[]): AppNeed | undefined =>
    allowed.find((need) => {
        if ("read" in ask) {
            return "read" in need && need.read === ask.read;
        }
        if ("write" in ask) {
            return "write" in need && need.write === ask.write;
        }
        const to = new URL("get" in ask ? ask.get : ask.post);
        // An address may carry a name and a password, which would be sent there: none is.
        return "site" in need && need.site === to.origin && to.username === "" && to.password === "";
    });

export const AppScreenSchema = z.object({
    parts: z.array(AppPartSchema).min(1).max(100),
    asks: z.array(AppAskSchema).max(8).optional(),
    /** What it is to be started with next time; what it does not keep is gone as its reader leaves. */
    keep: z.string().max(16_000).optional(),
});
export type AppScreen = z.infer<typeof AppScreenSchema>;

/** What happened, with the time it did (`now`, in ms since 1970), as the module has no clock. */
export type AppEvent = { readonly now: number } & (
    | { readonly event: "start"; readonly allowed: readonly AppNeed[]; readonly kept: string | null }
    | { readonly event: "press"; readonly id: string }
    | { readonly event: "change"; readonly id: string; readonly value: string | number | boolean | null }
    | { readonly event: "answer"; readonly id: string; readonly text: string }
    | { readonly event: "refused"; readonly id: string; readonly why: "not-allowed" | "missing" | "failed" }
);

const APP_DATA_ID = "intentic-app";
const DataSchema = z.object({ module: z.string().max(Math.ceil((APP_MODULE_MAX_BYTES * 4) / 3) + 4), needs: AppNeedsSchema });
const DATA_BLOCK = new RegExp(`<script type="application/json" id="${APP_DATA_ID}">([\\s\\S]*?)</script>`);

/** An app as it is filed with its document; `module` in base64. */
export type FiledApp = z.infer<typeof DataSchema>;
export const appDataScript = (app: FiledApp): string =>
    `<script type="application/json" id="${APP_DATA_ID}">${JSON.stringify(app).replace(/</g, "\\u003c")}</script>`;

/** The app a filed page holds; undefined for one that is none, or whose needs this app does not know. */
export const readApp = (html: string): FiledApp | undefined => {
    const block = DATA_BLOCK.exec(html)?.[1];
    return block === undefined ? undefined : DataSchema.safeParse(parseJsonOr(block, undefined)).data;
};
