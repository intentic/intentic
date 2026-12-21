// @ts-check
// Markdown mirrors for machine readers, generated from the just-built pages, all derived so none can drift:
// - /llms.txt: the llmstxt.org index. With `compact`, a short one (what the product is, when it fits, where to start)
//   that links the full index, since an agent reads it whole and a 35 KB index of API routes buries the answer
// - /llms-index.txt: every page as a titled link, written only alongside a compact llms.txt
// - /llms-full.txt: the same pages inlined, so one fetch is the whole site
// - /<page>.md: a Markdown mirror of each page, linked from its HTML as rel="alternate"
// noindex pages are excluded: what isn't for a search engine isn't for a model either.

import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { extractContent, htmlToMarkdown } from "./html-to-markdown.mjs";

/** `/docs/quickstart/` → `/docs/quickstart.md`; the site root → `/index.md`. */
export function markdownPathFor(pathname) {
    // A loop rather than `/\/+$/`, which rescans a long run of slashes from every one of them.
    let end = pathname.length;
    while (end > 0 && pathname[end - 1] === "/") {
        end -= 1;
    }
    const trimmed = pathname.slice(0, end);
    return trimmed === "" ? "/index.md" : `${trimmed}.md`;
}

/**
 * Point each Markdown link at a page that has a mirror to that mirror, keeping its fragment: `(https://x.dev/docs/a/#b)`
 * becomes `(https://x.dev/docs/a.md#b)`.
 * @param {string} markdown
 * @param {Map<string, string>} mirrors page URL → its mirror's URL
 */
function linkMirrors(markdown, mirrors) {
    return markdown.replace(/\]\((https?:\/\/[^\s()#?]+)(#[^\s()]*)?\)/g, (whole, url, hash = "") => {
        const mirror = mirrors.get(url) ?? mirrors.get(`${url}/`);
        return mirror === undefined ? whole : `](${mirror}${hash})`;
    });
}

/**
 * Write each page's Markdown mirror, once every page is known. A link from one mirrored page to another points at the
 * other's mirror, so an agent reading Markdown follows links without rewriting each one; a link elsewhere stays as written.
 * @param {Iterable<{ url: string, mdUrl: string, markdown: string, front: string, outPath: string }>} entries
 */
function writeMirrors(entries) {
    const list = [...entries];
    const mirrors = new Map(list.map((entry) => [entry.url, entry.mdUrl]));
    for (const entry of list) {
        entry.markdown = linkMirrors(entry.markdown, mirrors);
        mkdirSync(path.dirname(entry.outPath), { recursive: true });
        writeFileSync(entry.outPath, `${entry.front}\n${entry.markdown}\n`);
    }
}

function readMeta(html) {
    const title = html.match(/<title>([\s\S]*?)<\/title>/i)?.[1]?.trim();
    const description = html.match(/<meta name="description" content="([^"]*)"/i)?.[1];
    const modified = html.match(/<meta property="article:modified_time" content="([^"]*)"/i)?.[1];
    const noindex = /<meta name="robots" content="[^"]*noindex/i.test(html);
    return { title, description, modified, noindex };
}

function decodeAttr(value) {
    return value
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&amp;/g, "&");
}

function frontMatter(fields) {
    const lines = Object.entries(fields)
        .filter(([, value]) => value)
        // JSON strings are YAML double-quoted scalars too, including escapes for backslashes and line breaks.
        .map(([key, value]) => `${key}: ${JSON.stringify(String(value))}`);
    return `---\n${lines.join("\n")}\n---\n`;
}

/**
 * An llms.txt-shaped index: the name, the summary, optional details, then each section's built pages as titled links.
 * @param {{ name: string, summary: string }} head
 * @param {string | undefined} details
 * @param {{ label: string, paths: string[], short?: Record<string, { title: string, line: string }> }[]} listed
 * @param {Map<string, { mdUrl: string, title: string, description: string }>} built
 */
function indexLines(head, details, listed, built) {
    const lines = [`# ${head.name}`, "", `> ${head.summary}`];
    if (details) {
        lines.push("", details);
    }
    for (const section of listed) {
        const paths = section.paths.filter((pathname) => built.has(pathname));
        if (paths.length === 0) {
            continue;
        }
        lines.push("", `## ${section.label}`, "");
        for (const pathname of paths) {
            const entry = built.get(pathname);
            // A section may name its pages shorter than their <title> and meta description: the docs map does, so
            // every page fits in the compact index.
            const short = section.short?.[pathname];
            lines.push(`- [${short?.title ?? entry.title}](${entry.mdUrl}): ${short?.line ?? entry.description}`);
        }
    }
    return lines;
}

/**
 * Writes /llms.txt, and with `compact` also /llms-index.txt: the compact index then links the full one.
 * @param {string} distDir
 * @param {string} origin
 * @param {{ name: string, summary: string, details?: string, compact?: { details?: string, sections: { label: string, paths: string[] }[] } }} options
 * @param {Map<string, { mdUrl: string, title: string, description: string }>} built
 * @param {{ label: string, paths: string[] }[]} sections every section of the full index, "More" included
 */
function writeIndexes(distDir, origin, options, built, sections) {
    const index = indexLines(options, options.details, sections, built);
    if (!options.compact) {
        writeFileSync(path.join(distDir, "llms.txt"), `${index.join("\n")}\n`);
        return;
    }
    const short = indexLines(options, options.compact.details ?? options.details, options.compact.sections, built);
    short.push(
        "",
        "## Optional",
        "",
        `- [Every page](${origin}/llms-index.txt): the full index, including docs, comparisons and the API reference`,
        `- [Every page, inlined](${origin}/llms-full.txt): the whole site in one Markdown file`,
    );
    writeFileSync(path.join(distDir, "llms.txt"), `${short.join("\n")}\n`);
    writeFileSync(path.join(distDir, "llms-index.txt"), `${index.join("\n")}\n`);
}

/**
 * @typedef {{ label: string, paths: string[], short?: Record<string, { title: string, line: string }> }} LlmsSection
 * @param {{ name: string, summary: string, details?: string, sections?: LlmsSection[], compact?: { details?: string, sections: LlmsSection[] } }} options
 * @returns {import('astro').AstroIntegration}
 */
export default function llmsText(options) {
    let origin = "";

    return {
        name: "intentic-llms-text",
        hooks: {
            "astro:config:done": ({ config }) => {
                origin = config.site ? config.site.replace(/\/+$/, "") : "";
            },
            "astro:build:done": ({ dir, pages, logger }) => {
                const distDir = fileURLToPath(dir);
                /** @type {Map<string, { url: string, mdUrl: string, title: string, description: string, markdown: string, front: string, outPath: string }>} */
                const built = new Map();

                for (const page of pages) {
                    const pathname = `/${page.pathname}`;
                    const htmlPath = path.join(distDir, page.pathname, "index.html");
                    let html;
                    try {
                        html = readFileSync(htmlPath, "utf8");
                    } catch (error) {
                        // The 404 page is built as dist/404.html, not under its pathname; any other miss is a mirror lost.
                        if (!/^404\/?$/.test(page.pathname)) {
                            logger.warn(`${htmlPath} could not be read (${error.message}); ${pathname} has no Markdown mirror.`);
                        }
                        continue;
                    }

                    const meta = readMeta(html);
                    if (meta.noindex || !meta.title) {
                        continue;
                    }

                    const body = htmlToMarkdown(extractContent(html), { origin });
                    if (!body) {
                        logger.warn(`No extractable content for ${pathname}; skipping its Markdown mirror.`);
                        continue;
                    }

                    const title = decodeAttr(meta.title);
                    const description = decodeAttr(meta.description ?? "");
                    const url = `${origin}${pathname}`;
                    const mdPath = markdownPathFor(pathname);
                    const front = frontMatter({ title, description, url, updated: meta.modified?.slice(0, 10) });

                    // Points the HTML at its own mirror here: the mirror is written below, once every page is known.
                    const link = `<link rel="alternate" type="text/markdown" href="${mdPath}" title="Markdown">`;
                    writeFileSync(htmlPath, html.replace("</head>", `${link}</head>`));

                    built.set(pathname, {
                        url,
                        mdUrl: `${origin}${mdPath}`,
                        title,
                        description,
                        markdown: body,
                        front,
                        outPath: path.join(distDir, mdPath),
                    });
                }

                writeMirrors(built.values());

                const sections = options.sections ?? [{ label: "Pages", paths: [...built.keys()] }];
                const listed = new Set(sections.flatMap((section) => section.paths));
                const unlisted = [...built.keys()].filter((pathname) => pathname !== "/" && !listed.has(pathname));

                writeIndexes(distDir, origin, options, built, [...sections, ...(unlisted.length ? [{ label: "More", paths: unlisted }] : [])]);

                // Landing page first, then sections in reading order, the order a human would read them.
                const order = [...new Set(["/", ...sections.flatMap((section) => section.paths), ...unlisted])];
                const full = [`# ${options.name}`, "", `> ${options.summary}`, ""];
                for (const pathname of order) {
                    const entry = built.get(pathname);
                    if (!entry) {
                        continue;
                    }
                    // No title line: every page's Markdown already opens with its own h1.
                    full.push("", "---", "", `Source: ${entry.url}`, "", entry.markdown);
                }
                writeFileSync(path.join(distDir, "llms-full.txt"), `${full.join("\n")}\n`);

                logger.info(`llms.txt written with ${built.size} pages, plus their Markdown mirrors.`);
            },
        },
    };
}
