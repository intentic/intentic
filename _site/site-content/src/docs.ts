import { type Book, bookDestinations, bookHref, type BookPage, bookPages, type BookSection } from "./book";
import indexJson from "../../../docs/architecture/index.json" with { type: "json" };
import mapJson from "../../../docs/architecture/repo.json" with { type: "json" };
import type { MapDoc, MapGroup, MapPart } from "../../../docs/architecture/map.mjs";

// The docs are docs/architecture/repo.json (the map) and docs/guide/*.md (the how-tos), the same files the app's
// Documentation view draws, so the two cannot say different things. This turns them into a book: the map, a shelf per
// group with a page per part and the part's guides under it, and the three reference pages that are looked things up in.
// A page here is changed in those files, never in this one.

const map = mapJson as unknown as MapDoc & { readonly title: string; readonly start: readonly string[] };
const guides = new Map((indexJson as unknown as { guides: { id: string; title: string; oneLiner: string }[] }).guides.map((guide) => [guide.id, guide]));

export const docsMap = map;

// What a page is, for the route that draws it. A page absent from here has an .astro file of its own.
export type DocsPageKind = { kind: "map" } | { kind: "group"; group: MapGroup } | { kind: "part"; part: MapPart } | { kind: "guide"; id: string };

const PUBLISHED = "2026-12-23";
// Search truncates a description past this.
const DESCRIPTION_MAX = 160;

// As many whole sentences as fit.
const describe = (sentences: readonly string[]): string =>
    sentences.reduce((text, sentence) => (text !== "" && `${text} ${sentence}`.length > DESCRIPTION_MAX ? text : `${text} ${sentence}`.trim()), "");

const page = (id: string, title: string, sentences: readonly string[], children?: BookPage[]): BookPage => ({
    id,
    title,
    blurb: sentences[0] ?? title,
    meta: { title: `${title} · intentic docs`, description: describe(sentences), datePublished: PUBLISHED },
    children,
});

const guidePage = (id: string): BookPage => {
    const guide = guides.get(id);
    if (guide === undefined) {
        throw new Error(`docs.ts: the map names the guide "${id}", which docs/architecture/index.json does not have: run \`intentic-docs check --write\``);
    }
    return page(id, guide.title, [guide.oneLiner]);
};

const partsIn = (group: MapGroup): MapPart[] => map.components.filter((part) => part.group === group.id);

const shelf = (group: MapGroup): BookSection => ({
    label: group.name,
    entry: group.id,
    page: page(group.id, group.name, [`${group.asks}: ${partsIn(group).map((part) => part.name).join(", ")}.`]),
    groups: [{ items: partsIn(group).map((part) => page(part.id, part.name, [part.oneLiner, ...(part.facts ?? [])], (part.tasks ?? []).map(guidePage))) }],
});

export const docsBook: Book = {
    id: "docs",
    label: "Docs",
    sections: [
        {
            label: "Start",
            entry: "",
            groups: [
                {
                    items: [
                        {
                            ...page("", "Map", [`Every part of intentic on one map: ${(map.groups ?? []).map((group) => group.name.toLowerCase()).join(", ")}.`]),
                            meta: {
                                title: `${map.title} · intentic docs`,
                                description: `Every part of intentic on one map: ${(map.groups ?? []).map((group) => group.name.toLowerCase()).join(", ")}. Press one to see what it holds.`,
                                datePublished: PUBLISHED,
                            },
                        },
                        ...map.start.map(guidePage),
                    ],
                },
            ],
        },
        ...(map.groups ?? []).map(shelf),
        // Looked things up in, never read through: every field and call by name.
        {
            label: "Reference",
            entry: "build/manifest",
            groups: [
                {
                    items: [
                        {
                            id: "build/manifest",
                            title: "Manifest reference",
                            blurb: "Every field of intentic-extension.json",
                            meta: {
                                title: "Extension manifest reference · intentic docs",
                                description:
                                    "Every field of intentic-extension.json: views, viewers, commands, settings, capability cards, processes, listeners, agent plugins, the backend, permissions.",
                                datePublished: "2026-07-31",
                            },
                        },
                        {
                            id: "build/host",
                            title: "Host API",
                            blurb: "The IntenticApi an extension is handed",
                            meta: {
                                title: "Extension host API reference · intentic docs",
                                description:
                                    "Every member of the IntenticApi object: the typed daemon client, views, documents, commands, models and routing, plus the backend's activateServer surface.",
                                datePublished: "2026-08-07",
                            },
                        },
                        {
                            id: "network",
                            title: "Network protocol",
                            blurb: "Records your keys sign, of any kind, that anyone can hold and check",
                            meta: {
                                title: "The intentic network: keys, envelopes, shelters and registries · intentic docs",
                                description:
                                    "How intentic-network/4 works: authors named by the hash of their inception statement, envelopes each device signs, gaps that show, shelters, registries and guides. What runs today, and next.",
                                datePublished: "2026-12-05",
                            },
                        },
                    ],
                    // Another book's root, listed here so a builder finds it beside the other references.
                    links: [{ label: "Sandbox API", href: "/api/" }],
                },
            ],
        },
    ],
};

export const docsPages = bookPages(docsBook);
export const docsDestinations = bookDestinations(docsBook);

const known = new Set(docsPages.map((entry) => entry.id));

/** A docs page's address. An id that is no page fails the build rather than becoming a dead link. */
export function docsHref(id: string): string {
    if (!known.has(id)) {
        throw new Error(`docs.ts: no docs page "${id}"`);
    }
    return bookHref(docsBook, id);
}

/** Every page this repository's files draw, by address. */
export const drawnPages: ReadonlyMap<string, DocsPageKind> = new Map<string, DocsPageKind>([
    ["", { kind: "map" }],
    ...(map.groups ?? []).map((group): [string, DocsPageKind] => [group.id, { kind: "group", group }]),
    ...map.components.map((part): [string, DocsPageKind] => [part.id, { kind: "part", part }]),
    ...[...map.start, ...map.components.flatMap((part) => part.tasks ?? [])].map((id): [string, DocsPageKind] => [id, { kind: "guide", id }]),
]);

// Five steps in order, each a link to the page that owns it. Discover is the gallery; a new version starts again at
// Publish. `what` is a chip's hover: a few words.
export const extensionLifecycle: readonly { step: string; href: string; what: string; audience: "author" | "user" }[] = [
    { step: "Build", href: docsHref("build-extension"), what: "Manifest in your repo", audience: "author" },
    { step: "Publish", href: docsHref("publish-extension"), what: "One topic, auto PR", audience: "author" },
    { step: "Discover", href: "/extensions/", what: "Gallery, in-app browse", audience: "user" },
    { step: "Install", href: docsHref("install-extension"), what: "One approved commit", audience: "user" },
    { step: "Maintain", href: docsHref("publish-extension"), what: "New sha, new cycle", audience: "author" },
];
