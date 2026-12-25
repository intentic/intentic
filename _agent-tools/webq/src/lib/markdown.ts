// DOM to GitHub-flavored markdown for an agent reader: no character escaping except table pipes and code backticks,
// absolute URLs (a relative link is a broken fetch), data: images dropped to alt text. Mixed content flows: inline runs
// pool into a paragraph buffer flushed by a block; unknown elements are transparent containers.
import { attr, type Element, isElement, isText, type Node, rawTextOf } from "./dom.js";

const NON_CONTENT = new Set(["script", "style", "noscript", "template", "svg", "canvas", "iframe", "object", "embed", "link", "meta", "head"]);

const INLINE: Record<string, { open: string; close: string }> = {
    strong: { open: "**", close: "**" },
    b: { open: "**", close: "**" },
    em: { open: "*", close: "*" },
    i: { open: "*", close: "*" },
    del: { open: "~~", close: "~~" },
    s: { open: "~~", close: "~~" },
    strike: { open: "~~", close: "~~" },
    kbd: { open: "`", close: "`" },
};

const HEADINGS: Record<string, number> = { h1: 1, h2: 2, h3: 3, h4: 4, h5: 5, h6: 6 };

export interface MarkdownOptions {
    /** The page's final URL; every href/src resolves against it. Absent, URLs pass through untouched. */
    readonly baseUrl?: string | undefined;
}

// Blanks at a line's end are found as runs and the next character checked, since `/[ \t]+$/gm` would rescan a long run
// that ends mid-line from each of its characters. An empty next character is the text's end.
const BLANK_RUN = /[ \t]+/g;
const LINE_END = /^[\n\r\u2028\u2029]?$/;

export const renderMarkdown = (root: Element, options: MarkdownOptions = {}): string => {
    const blocks = renderFlow(root.childNodes, options);
    return `${blocks
        .join("\n\n")
        .replaceAll(BLANK_RUN, (run: string, at: number, text: string) => (LINE_END.test(text.charAt(at + run.length)) ? "" : run))
        .replaceAll(/\n{3,}/g, "\n\n")
        .trim()}\n`;
};

/* Children of a container: inline runs pool into paragraphs, block elements flush and stand alone. */
const renderFlow = (nodes: Node[], options: MarkdownOptions): string[] => {
    const blocks: string[] = [];
    let run = "";
    const flush = (): void => {
        const paragraph = collapse(run);
        if (paragraph !== "") {
            blocks.push(paragraph);
        }
        run = "";
    };
    for (const node of nodes) {
        if (isText(node)) {
            run += node.value;
            continue;
        }
        if (!isElement(node) || NON_CONTENT.has(node.tagName)) {
            continue;
        }
        const block = renderBlock(node, options);
        if (block === undefined) {
            run += renderInline(node, options);
        } else {
            flush();
            if (block !== "") {
                blocks.push(block);
            }
        }
    }
    flush();
    return blocks;
};

/** A block element's markdown, or undefined when the element is inline and belongs to the current run. */
const renderBlock = (el: Element, options: MarkdownOptions): string | undefined => {
    const heading = HEADINGS[el.tagName];
    if (heading !== undefined) {
        const text = collapse(renderInlineChildren(el, options));
        return text === "" ? "" : `${"#".repeat(heading)} ${text}`;
    }
    switch (el.tagName) {
        case "p":
            return collapse(renderInlineChildren(el, options));
        case "ul":
        case "ol":
            return renderList(el, options, 0);
        case "pre":
            return renderPre(el);
        case "blockquote":
            return renderFlow(el.childNodes, options)
                .join("\n\n")
                .split("\n")
                .map((line) => `> ${line}`.trimEnd())
                .join("\n");
        case "table":
            return renderTable(el, options);
        case "hr":
            return "---";
        case "figure": {
            const caption = el.childNodes.filter(isElement).find((child) => child.tagName === "figcaption");
            const body = renderFlow(
                el.childNodes.filter((child) => !(isElement(child) && child.tagName === "figcaption")),
                options,
            );
            const captionText = caption === undefined ? "" : collapse(renderInlineChildren(caption, options));
            return [body.join("\n\n"), captionText === "" ? "" : `*${captionText}*`].filter(Boolean).join("\n\n");
        }
        case "dl":
            return renderDefinitionList(el, options);
        case "details": {
            const summary = el.childNodes.filter(isElement).find((child) => child.tagName === "summary");
            const rest = renderFlow(
                el.childNodes.filter((child) => !(isElement(child) && child.tagName === "summary")),
                options,
            );
            const label = summary === undefined ? "" : `**${collapse(renderInlineChildren(summary, options))}**`;
            return [label, rest.join("\n\n")].filter(Boolean).join("\n\n");
        }
        case "div":
        case "section":
        case "article":
        case "main":
        case "body":
        case "aside":
        case "header":
        case "footer":
        case "nav":
        case "form":
        case "fieldset":
        case "address":
        case "center":
            return renderFlow(el.childNodes, options).join("\n\n");
        default:
            return undefined;
    }
};

const renderInlineChildren = (el: Element, options: MarkdownOptions): string =>
    el.childNodes.map((child) => (isText(child) ? child.value : isElement(child) ? renderInline(child, options) : "")).join("");

const renderInline = (el: Element, options: MarkdownOptions): string => {
    if (NON_CONTENT.has(el.tagName)) {
        return "";
    }
    if (el.tagName === "br") {
        // Sentinel, not "\n": HTML newlines are whitespace and collapse to spaces; only this survives as a break.
        return BR;
    }
    if (el.tagName === "img") {
        return renderImage(el, options);
    }
    if (el.tagName === "a") {
        return renderLink(el, options);
    }
    if (el.tagName === "code") {
        const code = rawTextOf(el).trim();
        return code.includes("`") ? `\`\` ${code} \`\`` : `\`${code}\``;
    }
    const wrap = INLINE[el.tagName];
    const inner = renderInlineChildren(el, options);
    if (wrap === undefined) {
        // Unknown/neutral inline (span, small, q) is transparent; blocks never reach here, flow dispatches those first.
        return inner;
    }
    const trimmed = collapse(inner);
    return trimmed === "" ? "" : `${wrap.open}${trimmed}${wrap.close}`;
};

const renderLink = (el: Element, options: MarkdownOptions): string => {
    const text = collapse(renderInlineChildren(el, options));
    const href = resolveUrl(attr(el, "href"), options.baseUrl);
    // resolveUrl passes these schemes through as written, so the check ignores case.
    if (href === undefined || /^(?:javascript|vbscript|data):/i.test(href)) {
        return text;
    }
    if (href.startsWith("mailto:") || href.startsWith("tel:")) {
        return text === "" ? href.slice(href.indexOf(":") + 1) : text;
    }
    if (text === "") {
        return "";
    }
    return `[${text}](${href})`;
};

const renderImage = (el: Element, options: MarkdownOptions): string => {
    const alt = attr(el, "alt")?.trim() ?? "";
    const src = resolveUrl(attr(el, "src"), options.baseUrl);
    if (src === undefined || src.startsWith("data:")) {
        return alt;
    }
    return `![${alt}](${src})`;
};

const renderList = (el: Element, options: MarkdownOptions, depth: number): string => {
    const ordered = el.tagName === "ol";
    const start = Number(attr(el, "start") ?? "1");
    const items = el.childNodes.filter(isElement).filter((child) => child.tagName === "li");
    const lines: string[] = [];
    items.forEach((item, index) => {
        const marker = ordered ? `${start + index}. ` : "- ";
        const indent = "    ".repeat(depth);
        // An item is flow of its own: loose text becomes the item line, nested lists/blocks follow.
        const nested: string[] = [];
        const inlineParts: string[] = [];
        for (const child of item.childNodes) {
            if (isText(child)) {
                inlineParts.push(child.value);
                continue;
            }
            if (!isElement(child)) {
                continue;
            }
            if (child.tagName === "ul" || child.tagName === "ol") {
                nested.push(renderList(child, options, depth + 1));
                continue;
            }
            // Rendered once: a second call here would double the work at every level of nesting.
            const block = renderBlock(child, options);
            if (block === undefined) {
                inlineParts.push(renderInline(child, options));
            } else if (block !== "") {
                nested.push(
                    block
                        .split("\n")
                        .map((line) => `${indent}    ${line}`.trimEnd())
                        .join("\n"),
                );
            }
        }
        lines.push(`${indent}${marker}${collapse(inlineParts.join(""))}`);
        lines.push(...nested);
    });
    return lines.join("\n");
};

const renderPre = (el: Element): string => {
    const codeChild = el.childNodes.filter(isElement).find((child) => child.tagName === "code");
    const classes = `${attr(el, "class") ?? ""} ${codeChild === undefined ? "" : (attr(codeChild, "class") ?? "")}`;
    const lang = /(?:language|lang)-([\w+-]+)/.exec(classes)?.[1] ?? "";
    const code = preTextOf(el).replace(/^\n/, "").trimEnd();
    // The fence must be longer than any backtick run inside the code it fences.
    const longestRun = Math.max(2, ...[...code.matchAll(/`+/g)].map((m) => m[0].length));
    const fence = "`".repeat(Math.max(3, longestRun + 1));
    return `${fence}${lang}\n${code}\n${fence}`;
};

// Elements that are a line of their own inside a <pre>: editors like CodeMirror render one <div> per line and no
// newline text between them, so the line breaks exist only as structure.
const PRE_LINE = new Set(["div", "p", "li", "tr", "section", "article", "table", "tbody", "ul", "ol", "h1", "h2", "h3", "h4", "h5", "h6"]);

/** A code block's text, with a line break at each <br> and around each block-level child. */
const preTextOf = (node: Node): string => {
    if (isText(node)) {
        return node.value;
    }
    if (!isElement(node) || NON_CONTENT.has(node.tagName)) {
        return "";
    }
    if (node.tagName === "br") {
        return "\n";
    }
    let text = "";
    let afterLine = false;
    for (const child of node.childNodes) {
        if (isElement(child) && PRE_LINE.has(child.tagName)) {
            if (text !== "" && !text.endsWith("\n")) {
                text += "\n";
            }
            // An empty line is a line element holding only a <br>: the element is the line, the <br> adds nothing.
            text += `${preTextOf(child).replace(/\n$/, "")}\n`;
            afterLine = true;
            continue;
        }
        // Pretty-printed markup puts a newline between line elements that already ended their line.
        if (afterLine && isText(child) && /^\r?\n$/.test(child.value)) {
            continue;
        }
        text += preTextOf(child);
        afterLine = false;
    }
    return text;
};

const renderTable = (el: Element, options: MarkdownOptions): string =>
    markdownTable(
        collectRows(el).map((tr) =>
            tr.childNodes
                .filter(isElement)
                .filter((cell) => cell.tagName === "td" || cell.tagName === "th")
                .map((cell) => collapse(renderInlineChildren(cell, options))),
        ),
    );

// `text.replaceAll(/[ \t]*\r?\n\s*/g, " ")` as a scan: that regex rescans a long run of blanks from each of them when
// no line break follows it.
const foldLineBreaks = (text: string): string => {
    let out = "";
    let cursor = 0;
    for (let lineBreak = text.indexOf("\n"); lineBreak !== -1; lineBreak = text.indexOf("\n", cursor)) {
        let start = lineBreak > cursor && text[lineBreak - 1] === "\r" ? lineBreak - 1 : lineBreak;
        while (start > cursor && (text[start - 1] === " " || text[start - 1] === "\t")) {
            start -= 1;
        }
        out += `${text.slice(cursor, start)} `;
        cursor = lineBreak + 1;
        while (cursor < text.length && /\s/.test(text.charAt(cursor))) {
            cursor += 1;
        }
    }
    return out + text.slice(cursor);
};

// One cell's text made safe inside a table row: a raw `|` would end the cell and a line break the row, so pipes are
// escaped and each break (with the blanks around it) folds into one space.
export const markdownCell = (text: string): string => foldLineBreaks(text).replaceAll("|", "\\|");

export interface MarkdownTableOptions {
    // Per column; a `right` column gets the `---:` marker, anything else plain `---`.
    readonly align?: readonly ("left" | "right")[];
}

// A GFM table from rows of plain cell text, the first row the header, every row padded out to the widest and every cell
// passed through markdownCell; no rows is no table. The one table writer for webq's pages and fileq's sheets, archives
// and profiles, so a cell is escaped the same way whatever produced it.
export const markdownTable = (rows: readonly (readonly string[])[], options: MarkdownTableOptions = {}): string => {
    if (rows.length === 0) {
        return "";
    }
    const width = Math.max(...rows.map((row) => row.length));
    const line = (cells: readonly string[]): string => `| ${cells.join(" | ")} |`;
    const cellsOf = (row: readonly string[]): string[] => Array.from({ length: width }, (_, index) => markdownCell(row[index] ?? ""));
    const [header, ...body] = rows as [readonly string[], ...(readonly string[])[]];
    const rule = Array.from({ length: width }, (_, index) => (options.align?.[index] === "right" ? "---:" : "---"));
    return [line(cellsOf(header)), line(rule), ...body.map((row) => line(cellsOf(row)))].join("\n");
};

const collectRows = (el: Element): Element[] => {
    const rows: Element[] = [];
    for (const child of el.childNodes.filter(isElement)) {
        if (child.tagName === "tr") {
            rows.push(child);
        } else if (child.tagName === "thead" || child.tagName === "tbody" || child.tagName === "tfoot") {
            rows.push(...child.childNodes.filter(isElement).filter((row) => row.tagName === "tr"));
        }
    }
    return rows;
};

const renderDefinitionList = (el: Element, options: MarkdownOptions): string => {
    const lines: string[] = [];
    for (const child of el.childNodes.filter(isElement)) {
        if (child.tagName === "dt") {
            lines.push(`**${collapse(renderInlineChildren(child, options))}**`);
        } else if (child.tagName === "dd") {
            lines.push(`: ${collapse(renderInlineChildren(child, options))}`);
        }
    }
    return lines.join("\n");
};

const resolveUrl = (raw: string | undefined, base: string | undefined): string | undefined => {
    if (raw === undefined || raw === "") {
        return undefined;
    }
    const trimmed = raw.trim();
    if (/^(?:javascript|mailto|tel|data):/i.test(trimmed)) {
        return trimmed;
    }
    try {
        return base === undefined ? trimmed : new URL(trimmed, base).href;
    } catch {
        return undefined;
    }
};

// Control character no HTML text node carries; whitespace collapse skips it, and only it becomes a line break.
const BR = "\u0001";

// Collapses whitespace without eating <br>'s line breaks: splits on the sentinel first, so only the rejoins are
// newlines. Split, not a regex over the control character (a lint error elsewhere).
const collapse = (text: string): string =>
    text
        .split(BR)
        .map((part) => part.replaceAll(/\s+/g, " ").trim())
        .join("\n")
        .trim();
