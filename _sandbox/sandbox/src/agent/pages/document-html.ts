import {
    DOCUMENT_LINES_MAX,
    type DocumentLeaf,
    type DocumentPart,
    type DocumentPartOf,
    documentPictureTag,
    type TypedDocument,
    withPictures,
} from "@intentic/sandbox-contract/text/typed-document";
import { Marked } from "marked";

// A TYPED DOCUMENT'S PLAIN COPY: what it says as HTML with no script, for wherever its parts are not known (a share, a
// download, an app older than they are). The chat and a tab of its own never draw this: they draw the parts, which are
// filed with it (typed-document.ts). So it is plain and whole rather than pretty.

const ESCAPES: Readonly<Record<string, string>> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const said = (text: string): string => text.replace(/[&<>"']/g, (char) => ESCAPES[char] ?? char);

// An address the copy may lead to; any other link is its words.
const WEB = /^(?:https?:|mailto:)/i;

// Markdown with none of its own HTML let through, and no picture: those are parts, filed with the document.
const prose = new Marked({
    gfm: true,
    renderer: {
        html: ({ text }) => said(text),
        image: ({ text }) => said(text),
        link({ href, tokens }) {
            const inner = this.parser.parseInline(tokens);
            return WEB.test(href) ? `<a href="${said(href)}" rel="noopener noreferrer" target="_blank">${inner}</a>` : inner;
        },
    },
});

const headed = (title: string | undefined, inner: string): string =>
    `<figure>${title === undefined ? "" : `<figcaption>${said(title)}</figcaption>`}${inner}</figure>`;
const number = (value: number, unit = ""): string => said(`${value.toLocaleString("en-US", { maximumFractionDigits: 6 })}${unit}`);
const cellOf = (cell: string | number | null, unit?: string): string =>
    typeof cell === "number" ? `<td class="number">${number(cell, unit)}</td>` : `<td>${said(cell ?? "")}</td>`;
const tableOf = (head: readonly string[], rows: readonly string[]): string =>
    `<div class="wide"><table><thead><tr>${head.map((name) => `<th>${said(name)}</th>`).join("")}</tr></thead><tbody>${rows.map((row) => `<tr>${row}</tr>`).join("")}</tbody></table></div>`;

const barsOf = ({ title, items }: DocumentPartOf<"bars">): string => {
    const most = Math.max(...items.map(({ value }) => value), 0) || 1;
    return headed(
        title,
        `<table class="bars">${items
            .map(
                ({ label, value, display }) =>
                    `<tr><td>${said(label)}</td><td class="track"><i style="width:${((value / most) * 100).toFixed(1)}%"></i></td><td class="number">${display === undefined ? number(value) : said(display)}</td></tr>`,
            )
            .join("")}</table>`,
    );
};

// Lines as the numbers they are: a table is read where nothing draws them.
const linesOf = ({ title, unit, x, series }: DocumentPartOf<"lines">): string =>
    headed(
        title,
        tableOf(
            ["", ...series.slice(0, DOCUMENT_LINES_MAX).map(({ name }) => name)],
            x.map((at, index) => `<td>${said(at)}</td>${series.map(({ values }) => cellOf(values[index] ?? null, unit)).join("")}`),
        ),
    );

const graphOf = ({ title, nodes, edges }: DocumentPartOf<"graph">): string => {
    const called = new Map(nodes.map(({ id, label }) => [id, label]));
    const name = (id: string): string => said(called.get(id) ?? id);
    const alone = nodes.filter(({ id }) => !edges.some(({ from, to }) => from === id || to === id));
    return headed(
        title,
        `<ul>${[...edges.map(({ from, to }) => `<li>${name(from)} → ${name(to)}</li>`), ...alone.map(({ id }) => `<li>${name(id)}</li>`)].join("")}</ul>`,
    );
};

const STEP_MARKS = { done: "✓", doing: "→", todo: "○", failed: "✗" } as const;

/** `pictures` takes the next one's place among those of the document. */
const htmlOf = (part: DocumentPart, pictures: { next: number }): string => {
    const all = (parts: readonly DocumentLeaf[]): string => parts.map((inner) => htmlOf(inner, pictures)).join("");
    switch (part.kind) {
        case "text":
            return prose.parse(part.markdown, { async: false });
        case "stats":
            return `<dl class="stats">${part.items
                .map(
                    ({ label, value, note, tone }) =>
                        `<div><dt>${said(label)}</dt><dd class="${tone ?? ""}">${said(value)}</dd>${note === undefined ? "" : `<dd class="note">${said(note)}</dd>`}</div>`,
                )
                .join("")}</dl>`;
        case "bars":
            return barsOf(part);
        case "lines":
            return linesOf(part);
        case "table":
            return headed(
                part.title,
                tableOf(
                    part.columns.map(({ name }) => name),
                    part.rows.map((row) => row.map((cell, index) => cellOf(cell, part.columns[index]?.unit)).join("")),
                ),
            );
        case "facts":
            return tableOf(
                [],
                part.items.map(({ name, value }) => `<th>${said(name)}</th><td>${said(value)}</td>`),
            ).replace("<thead><tr></tr></thead>", "");
        case "steps":
            return `<ul class="steps">${part.items
                .map(
                    ({ title, state, note }) =>
                        `<li>${STEP_MARKS[state]} ${said(title)}${note === undefined ? "" : `<div class="note">${said(note)}</div>`}</li>`,
                )
                .join("")}</ul>`;
        case "notice":
            return `<p class="notice ${part.tone}">${said(part.text)}</p>`;
        case "picture": {
            const tag = documentPictureTag(pictures.next, said(part.src), said(part.alt));
            pictures.next += 1;
            return `<figure>${tag}${part.caption === undefined ? "" : `<figcaption>${said(part.caption)}</figcaption>`}</figure>`;
        }
        case "graph":
            return graphOf(part);
        // Nobody to answer where this is read.
        case "actions":
            return "";
        case "columns":
            return `<div class="columns">${part.columns.map((column) => `<div>${all(column)}</div>`).join("")}</div>`;
        case "fold":
            return `<details${part.open === true ? " open" : ""}><summary>${said(part.title)}</summary>${all(part.parts)}</details>`;
    }
};

const STYLE = `h1,h2,h3,h4{line-height:1.3;margin:1.2em 0 .4em}h1{font-size:1.4em}h2{font-size:1.2em}h3,h4{font-size:1em}
figure{margin:1em 0}figcaption{font-size:12px;color:var(--muted-foreground);margin-bottom:6px}img{max-width:100%;border-radius:var(--radius)}
.wide{overflow-x:auto}table{border-collapse:collapse;width:100%;font-size:13px}th,td{text-align:left;padding:6px 8px;border-bottom:1px solid var(--border);vertical-align:top}th{font-weight:500;color:var(--muted-foreground)}
.number{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}.track{width:60%}.track i{display:block;height:10px;min-width:1px;border-radius:0 4px 4px 0;background:var(--chart-1)}.bars td{border:0;padding:3px 8px 3px 0;vertical-align:middle}
.stats{display:flex;flex-wrap:wrap;gap:16px 36px;margin:1em 0}.stats dt,.note{font-size:12px;color:var(--muted-foreground)}.stats dd{margin:0}.stats dd:not(.note){font-size:20px;font-weight:600}
.good{color:var(--success)}.warning{color:var(--warning)}.bad{color:var(--danger)}.steps{list-style:none;padding:0}.steps li{margin:.4em 0}.notice{border-left:3px solid currentColor;padding-left:12px}
.columns{display:flex;flex-wrap:wrap;gap:24px}.columns>div{flex:1 1 260px;min-width:0}pre{overflow-x:auto;background:var(--code-background);padding:12px;border-radius:var(--radius)}code{font-family:var(--font-mono);font-size:.92em}
details{border-top:1px solid var(--border);padding:8px 0}summary{cursor:pointer;font-weight:500}`;

/** `document` as its plain copy, its pictures by the paths it names, for the page's own carrying to bring in (page-assets.ts). */
export const documentHtml = (title: string, document: TypedDocument): string => {
    const pictures = { next: 0 };
    const body = document.parts.map((part) => htmlOf(part, pictures)).join("\n");
    return `<!doctype html>\n<html><head><meta charset="utf-8"><title>${said(title)}</title><style>${STYLE}</style></head><body>\n${body}\n</body></html>`;
};

/** `document` as it is filed beside that copy: each picture by its place there, in the order the copy has them. */
export const filedDocument = (document: TypedDocument): TypedDocument => {
    let next = 0;
    return withPictures(document, () => `picture:${next++}`);
};
