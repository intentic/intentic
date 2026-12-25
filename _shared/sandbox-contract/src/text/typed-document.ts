import { parseJsonOr } from "@intentic/base/json";
import { z } from "zod";

// WHAT AN AGENT SHOWS AS PARTS RATHER THAN AS A PAGE (its `show_document` tool): a closed list of kinds, each said as data,
// which the reader's own app draws with its own controls. Nothing here is markup, a style or a script, so there is
// nothing to seal, nothing to load, and one document looks at home in every theme and on every screen. New content is a
// new kind in this list, never HTML let through.
//
// It is filed like a page the agent showed (agent/pages/page-store.ts): an HTML file that is a plain copy of it, readable
// on its own where nothing knows its parts (a share, a download, an app older than this), with the parts as a data block
// inside, which is what the chat and a tab of its own draw.

const label = z.string().min(1).max(200);
const sentence = z.string().min(1).max(2000);

/** What a figure or a state means to its reader. Said in a colour and in a mark beside it, never in the colour alone. */
export const DOCUMENT_TONES = ["good", "warning", "bad"] as const;
const tone = z.enum(DOCUMENT_TONES);

const text = z.object({ kind: z.literal("text"), markdown: z.string().min(1).max(60_000).describe("Markdown prose.") });

const stats = z.object({
    kind: z.literal("stats"),
    items: z
        .array(
            z.object({
                label,
                value: z.string().min(1).max(60).describe('As it is read: "$186,340", "3 of 42".'),
                note: label.optional(),
                tone: tone.optional(),
            }),
        )
        .min(1)
        .max(12),
});

const bars = z.object({
    kind: z.literal("bars"),
    title: label.optional(),
    items: z
        .array(z.object({ label, value: z.number().nonnegative(), display: label.optional().describe("The value as it is read, with its unit.") }))
        .min(1)
        .max(60),
});

/** As many lines as there are colours a reader can tell apart. */
export const DOCUMENT_LINES_MAX = 5;
const lines = z.object({
    kind: z.literal("lines"),
    title: label.optional(),
    unit: z.string().max(20).optional().describe('Written after each value: "%", " ms".'),
    x: z.array(z.string().max(60)).min(2).max(1000).describe("What each point is of, left to right: days, versions."),
    series: z
        .array(z.object({ name: label, values: z.array(z.number().nullable()).max(1000).describe("One per x; null where there is none.") }))
        .min(1)
        .max(DOCUMENT_LINES_MAX),
});

const table = z.object({
    kind: z.literal("table"),
    title: label.optional(),
    columns: z
        .array(z.object({ name: z.string().max(200), unit: z.string().max(20).optional().describe("Written after each number of it.") }))
        .min(1)
        .max(16),
    rows: z
        .array(z.array(z.union([z.string().max(2000), z.number(), z.null()])).max(16))
        .max(2000)
        .describe("Numbers as numbers, so the reader can sort by them."),
});

const facts = z.object({
    kind: z.literal("facts"),
    items: z
        .array(z.object({ name: label, value: sentence }))
        .min(1)
        .max(60),
});

export const DOCUMENT_STEP_STATES = ["done", "doing", "todo", "failed"] as const;
const steps = z.object({
    kind: z.literal("steps"),
    items: z
        .array(z.object({ title: label, state: z.enum(DOCUMENT_STEP_STATES), note: sentence.optional() }))
        .min(1)
        .max(60),
});

const notice = z.object({ kind: z.literal("notice"), tone: z.enum(["info", ...DOCUMENT_TONES]), text: sentence });

/** Where a filed document names one of the pictures filed with it: `picture:<n>`, the `n`th of its plain copy. */
const FILED_PICTURE = /^picture:(\d{1,3})$/;
const picture = z.object({
    kind: z.literal("picture"),
    src: z.string().min(1).max(4096).describe("A picture file's path."),
    alt: label,
    caption: sentence.optional(),
});

const graph = z.object({
    kind: z.literal("graph"),
    title: label.optional(),
    direction: z.enum(["LR", "TB"]).optional(),
    nodes: z
        .array(z.object({ id: label, label, note: label.optional() }))
        .min(1)
        .max(80),
    edges: z.array(z.object({ from: label, to: label, dashed: z.boolean().optional() })).max(200),
});

const actions = z.object({
    kind: z.literal("actions"),
    items: z
        .array(
            z.object({
                label: z.string().min(1).max(60),
                says: sentence.describe("What a press puts in the reader's message box, for them to send."),
            }),
        )
        .min(1)
        .max(8),
});

const DRAWN = [text, stats, bars, lines, table, facts, steps, notice, graph, actions] as const;
const LEAVES = [...DRAWN, picture] as const;
const leaf = z.discriminatedUnion("kind", LEAVES);

/** The two kinds that hold others, each a `held`. */
const holdersOf = <Held extends z.ZodType>(held: Held) =>
    [
        z.object({
            kind: z.literal("columns"),
            columns: z.array(z.array(held).min(1).max(20)).min(2).max(3).describe("Side by side where there is room."),
        }),
        z.object({ kind: z.literal("fold"), title: label, open: z.boolean().optional(), parts: z.array(held).min(1).max(40) }),
    ] as const;

export const DocumentPartSchema = z.discriminatedUnion("kind", [...LEAVES, ...holdersOf(leaf)]);
export const TypedDocumentSchema = z.object({ parts: z.array(DocumentPartSchema).min(1).max(100) });

export type DocumentPart = z.infer<typeof DocumentPartSchema>;
export type TypedDocument = z.infer<typeof TypedDocumentSchema>;
export type DocumentPartOf<Kind extends DocumentPart["kind"]> = Extract<DocumentPart, { readonly kind: Kind }>;
export type DocumentLeaf = z.infer<typeof leaf>;

/* WHAT A DOCUMENT THAT IS AN APP DRAWS BESIDE THEM (document-app.ts): what its reader presses and fills in. */

const controlId = z.string().min(1).max(100);
const fields = z.object({
    kind: z.literal("fields"),
    items: z
        .array(
            z.discriminatedUnion("type", [
                z.object({
                    type: z.literal("text"),
                    id: controlId,
                    label,
                    value: z.string().max(20_000),
                    lines: z.number().int().min(1).max(30).optional(),
                }),
                z.object({ type: z.literal("number"), id: controlId, label, value: z.number().nullable(), unit: z.string().max(20).optional() }),
                z.object({ type: z.literal("switch"), id: controlId, label, value: z.boolean() }),
                z.object({
                    type: z.literal("choice"),
                    id: controlId,
                    label,
                    value: z.string().max(200),
                    options: z
                        .array(z.object({ value: z.string().max(200), label }))
                        .min(1)
                        .max(200),
                }),
            ]),
        )
        .min(1)
        .max(40),
});
const buttons = z.object({
    kind: z.literal("buttons"),
    items: z
        .array(z.object({ id: controlId, label: z.string().min(1).max(60), main: z.boolean().optional(), off: z.boolean().optional() }))
        .min(1)
        .max(12),
});
// Given whole, never by an address: loading one would tell whoever is there whatever the app put in it.
const appPicture = picture.extend({
    src: z
        .string()
        .max(2_000_000)
        .regex(/^data:image\/[a-z0-9.+-]+[;,]/, "is not a picture given whole, as data:image/png;base64,…"),
});
const APP_LEAVES = [...DRAWN, appPicture, fields, buttons] as const;
const appLeaf = z.discriminatedUnion("kind", APP_LEAVES);
export const AppPartSchema = z.discriminatedUnion("kind", [...APP_LEAVES, ...holdersOf(appLeaf)]);
export type AppPart = z.infer<typeof AppPartSchema>;
export type AppPartOf<Kind extends AppPart["kind"]> = Extract<AppPart, { readonly kind: Kind }>;

/** Every part that holds no others, in reading order. */
export const leavesOf = (document: { readonly parts: readonly AppPart[] }): readonly z.infer<typeof appLeaf>[] =>
    document.parts.flatMap((part) => (part.kind === "columns" ? part.columns.flat() : part.kind === "fold" ? part.parts : [part]));

/** A copy of `document` with each of its pictures named as `named` says. */
export const withPictures = (document: TypedDocument, named: (src: string) => string): TypedDocument => {
    const leafOf = (part: DocumentLeaf): DocumentLeaf => (part.kind === "picture" ? { ...part, src: named(part.src) } : part);
    return {
        parts: document.parts.map((part) => {
            switch (part.kind) {
                case "columns":
                    return { ...part, columns: part.columns.map((column) => column.map(leafOf)) };
                case "fold":
                    return { ...part, parts: part.parts.map(leafOf) };
                default:
                    return leafOf(part);
            }
        }),
    };
};

/** What is wrong with a document its shape alone does not say, in words its writer can act on. */
export const documentFaults = (document: { readonly parts: readonly AppPart[] }): readonly string[] =>
    leavesOf(document).flatMap((part) => {
        switch (part.kind) {
            case "lines":
                return part.series
                    .filter(({ values }) => values.length !== part.x.length)
                    .map(({ name, values }) => `The line "${name}" has ${values.length} values for ${part.x.length} places on x.`);
            case "table": {
                const wrong = part.rows.findIndex((row) => row.length !== part.columns.length);
                return wrong < 0
                    ? []
                    : [`Row ${wrong + 1} of the table has ${part.rows[wrong]?.length ?? 0} cells for ${part.columns.length} columns.`];
            }
            case "graph": {
                const ids = new Set(part.nodes.map(({ id }) => id));
                const missing = [...new Set(part.edges.flatMap(({ from, to }) => [from, to]).filter((id) => !ids.has(id)))];
                return missing.length === 0 ? [] : [`The graph has edges to nodes it does not list: ${missing.join(", ")}.`];
            }
            default:
                return [];
        }
    });

export const DOCUMENT_DATA_ID = "intentic-document";
export const documentDataScript = (document: TypedDocument): string =>
    `<script type="application/json" id="${DOCUMENT_DATA_ID}">${JSON.stringify(document).replace(/</g, "\\u003c")}</script>`;
const DATA_BLOCK = new RegExp(`<script type="application/json" id="${DOCUMENT_DATA_ID}">([\\s\\S]*?)</script>`);

/** A picture as the plain copy holds it: one spelling, so it is found again. */
export const documentPictureTag = (index: number, src: string, alt: string): string => `<img data-picture="${index}" src="${src}" alt="${alt}">`;
const PICTURES = /<img data-picture="(\d{1,3})" src="(data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]*)"/g;

/**
 * The document a filed page holds, its pictures by the address the reader's app may draw; undefined for any other page, and
 * for one with a part this app does not know, whose plain copy is what it shows.
 */
export const readDocument = (html: string): TypedDocument | undefined => {
    const block = DATA_BLOCK.exec(html)?.[1];
    const read = block === undefined ? undefined : TypedDocumentSchema.safeParse(parseJsonOr(block, undefined)).data;
    if (read === undefined) {
        return undefined;
    }
    const pictures = new Map([...html.matchAll(PICTURES)].map((match) => [match[1], match[2] ?? ""]));
    // One that was not there when it was filed has no address: its words stand in its place.
    return withPictures(read, (src) => pictures.get(FILED_PICTURE.exec(src)?.[1] ?? "") ?? "");
};
