import { readFile } from "node:fs/promises";
import { posix } from "node:path";
import type { Unzipped } from "fflate";
import type { DerivedDoc, Deriver } from "./deriver.js";
import { attributeOf, decodeEntities } from "../xml.js";

/* EPUBs: a zip of XHTML chapters, read in the order the package document (the OPF) says they are read. */

const MAX_MARKDOWN_BYTES = 2 * 1024 * 1024;
const CONTAINER = "META-INF/container.xml";

interface ManifestItem {
    readonly href: string;
    readonly mediaType: string;
    readonly nav: boolean;
}

interface Package {
    readonly dir: string;
    readonly title: string | undefined;
    readonly manifest: Map<string, ManifestItem>;
    readonly spine: string[];
}

const decoder = new TextDecoder();

const partOf = (zip: Unzipped, name: string): string | undefined => (zip[name] === undefined ? undefined : decoder.decode(zip[name]));

const manifestOf = (opf: string): Map<string, ManifestItem> => {
    const items = new Map<string, ManifestItem>();
    for (const match of opf.matchAll(/<(?:opf:)?item\b([^>]*?)\/?>/g)) {
        const attributes = match[1] ?? "";
        const id = attributeOf(attributes, "id");
        const href = attributeOf(attributes, "href");
        if (id !== undefined && href !== undefined) {
            items.set(id, {
                href,
                mediaType: attributeOf(attributes, "media-type") ?? "",
                nav: (attributeOf(attributes, "properties") ?? "").split(/\s+/).includes("nav"),
            });
        }
    }
    return items;
};

const spineOf = (opf: string): string[] =>
    [...opf.matchAll(/<(?:opf:)?itemref\b([^>]*?)\/?>/g)]
        .map((match) => attributeOf(match[1] ?? "", "idref"))
        .filter((idref): idref is string => idref !== undefined);

const opfPathOf = (container: string | undefined): string | undefined =>
    container === undefined ? undefined : /full-path\s*=\s*"([^"]+)"/.exec(container)?.[1];

const parsePackage = (opfPath: string, opf: string): Package => {
    const titleMatch = /<dc:title[^>]*>([\s\S]*?)<\/dc:title>/.exec(opf);
    const raw = titleMatch?.[1]?.trim() ?? "";
    return { dir: posix.dirname(opfPath), title: raw === "" ? undefined : decodeEntities(raw), manifest: manifestOf(opf), spine: spineOf(opf) };
};

const chapterPathOf = (pkg: Package, idref: string): string | undefined => {
    const item = pkg.manifest.get(idref);
    if (item === undefined || item.nav || !/x?html/.test(item.mediaType)) {
        return undefined;
    }
    return posix.normalize(posix.join(pkg.dir, decodeURIComponent(item.href.split("#")[0] ?? item.href)));
};

const notesOf = (rendered: number, chapters: number, missing: number, capped: boolean): string[] => {
    const notes: string[] = [];
    if (capped) {
        notes.push(`showing ${rendered} of ${chapters} chapters: cut at ${Math.round(MAX_MARKDOWN_BYTES / 1024 / 1024)} MB of text`);
    }
    if (missing > 0) {
        notes.push(`${missing} spine item${missing === 1 ? "" : "s"} named in the package but absent from the archive`);
    }
    if (chapters === 0) {
        notes.push("no readable chapters in this EPUB");
    }
    return notes;
};

export const epubDeriver: Deriver = {
    name: "epub",
    version: 1,
    derive: async (absPath): Promise<DerivedDoc> => {
        const [{ unzipSync }, { bodyOf, metaOf, parseHtml }, { renderMarkdown }, raw] = await Promise.all([
            import("fflate"),
            import("@intentic/webq/dom"),
            import("@intentic/webq/markdown"),
            readFile(absPath),
        ]);
        const archive = new Uint8Array(raw);
        // Only inflate container.xml, the OPF, and the XHTML spine items — never embedded images, fonts or audio.
        const containerZip = unzipSync(archive, { filter: (file) => file.name === CONTAINER });
        const opfPath = opfPathOf(partOf(containerZip, CONTAINER));
        const opf = opfPath === undefined ? undefined : partOf(unzipSync(archive, { filter: (file) => file.name === opfPath }), opfPath);
        if (opfPath === undefined || opf === undefined) {
            return { markdown: "", notes: ["no package document (OPF) found: META-INF/container.xml is missing or points nowhere"] };
        }
        const pkg = parsePackage(opfPath, opf);
        const chapterPaths = new Set(pkg.spine.flatMap((idref) => chapterPathOf(pkg, idref) ?? []));
        const zip = chapterPaths.size === 0 ? {} : unzipSync(archive, { filter: (file) => chapterPaths.has(file.name) });
        const sections: string[] = [];
        let bytes = 0;
        let chapters = 0;
        let missing = 0;
        for (const idref of pkg.spine) {
            const path = chapterPathOf(pkg, idref);
            if (path === undefined) {
                continue;
            }
            const html = partOf(zip, path);
            if (html === undefined) {
                missing += 1;
                continue;
            }
            const doc = parseHtml(html);
            const body = bodyOf(doc);
            const markdown = body === undefined ? "" : renderMarkdown(body).trim();
            if (markdown === "") {
                continue;
            }
            chapters += 1;
            if (bytes < MAX_MARKDOWN_BYTES) {
                const chapter = markdown.startsWith("#") ? markdown : `## ${metaOf(doc).title || posix.basename(path)}\n\n${markdown}`;
                sections.push(chapter); // past the cap a chapter is counted, not rendered, so the note can say how many
                bytes += chapter.length;
            }
        }
        return { markdown: sections.join("\n\n"), title: pkg.title, notes: notesOf(sections.length, chapters, missing, bytes >= MAX_MARKDOWN_BYTES) };
    },
};
