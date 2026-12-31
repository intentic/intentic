import { el, glyphButton } from "../dom.js";
import { CHECK, COPY } from "../glyphs.js";
import type { Words } from "./words.js";

/* AN ANSWER'S MARKDOWN, drawn: headings, lists, tables, quotes, code, links and emphasis, which is what an agent writes. Made
   of elements and text alone, so whatever stands in a message, a stranger's words an agent repeats among it, is never markup.
   While an answer is being written only its last block is drawn again: what stands above it does not change by a pixel. */

type Blocks = readonly { readonly source: string; readonly draw: (words: Words) => HTMLElement }[];

// Where a link may lead. An answer is written from what a stranger said, and some addresses run what they say.
const SAFE = /^(?:https?:\/\/|mailto:|tel:)/i;
const link = (href: string, children: readonly Node[]): Node => {
    if (!SAFE.test(href)) {
        const words = document.createDocumentFragment();
        words.append(...children);
        return words;
    }
    const anchor = el("a", { href, target: "_blank", rel: "noopener noreferrer nofollow" });
    anchor.append(...children);
    return anchor;
};

// Tried where each one starts, the first to match wins: code before anything that could stand in it.
const INLINE: readonly { readonly at: RegExp; readonly draw: (match: RegExpExecArray, isPlain: boolean) => Node }[] = [
    { at: /(`+)(.+?)\1(?!`)/su, draw: ([, , code = ""]) => el("code", { class: code.length > 28 ? undefined : "short" }, code.replace(/^ (.*[^ ].*) $/su, "$1")) },
    { at: /!?\[((?:[^[\]]|\[[^\]]*\])*)\]\(\s*<?((?:[^\s()<>]|\([^\s()]*\))*)>?(?:\s+["'(][^)]*["')])?\s*\)/u, draw: ([, words = "", href = ""]) => link(href, inline(words)) },
    { at: /<((?:https?:\/\/|mailto:)[^\s<>]+)>/u, draw: ([, href = ""]) => link(href, [text(href.replace(/^mailto:/, ""))]) },
    { at: /https?:\/\/[^\s<>]*[^\s<>.,;:!?"'\])}]/u, draw: ([href]) => link(href, [text(href)]) },
    { at: /\*\*(?=\S)(.+?\S|\S)\*\*|__(?=\S)(.+?\S|\S)__(?!\w)/su, draw: ([, stars, bars]) => wrap("strong", stars ?? bars ?? "") },
    { at: /\*(?=[^\s*])(.*?[^\s*]|[^\s*])\*(?!\*)|(?<!\w)_(?=[^\s_])(.*?[^\s_]|[^\s_])_(?!\w)/su, draw: ([, stars, bars]) => wrap("em", stars ?? bars ?? "") },
    { at: /~~(?=\S)(.+?\S|\S)~~/su, draw: ([, words = ""]) => wrap("s", words) },
    { at: / {2,}\n|\\\n/u, draw: () => el("br") },
    { at: /\\([\\`*_{}[\]()#+\-.!~|<>])/u, draw: ([, character = ""]) => text(character) },
];
// What the visitor wrote is theirs as typed; only what is plainly code or an address is drawn as one.
const TYPED = [0, 2, 3];

const text = (words: string): Text => document.createTextNode(words);
const wrap = (tag: "strong" | "em" | "s", words: string): Node => {
    const node = el(tag);
    node.append(...inline(words));
    return node;
};

/** One line's words with what is marked in them. `rules`: which marks are read, all of them when unset. */
const inline = (source: string, rules?: readonly number[]): Node[] => {
    const nodes: Node[] = [];
    let rest = source;
    while (rest !== "") {
        let best: { readonly match: RegExpExecArray; readonly draw: (match: RegExpExecArray, isPlain: boolean) => Node } | undefined;
        for (const [index, { at, draw }] of INLINE.entries()) {
            const match = rules !== undefined && !rules.includes(index) ? null : at.exec(rest);
            if (match !== null && (best === undefined || match.index < best.match.index)) {
                best = { match, draw };
            }
        }
        if (best === undefined) {
            nodes.push(text(rest));
            break;
        }
        if (best.match.index > 0) {
            nodes.push(text(rest.slice(0, best.match.index)));
        }
        nodes.push(best.draw(best.match, rules !== undefined));
        rest = rest.slice(best.match.index + best.match[0].length);
    }
    return nodes;
};

const COPIED_MS = 1_600;
/** Puts words on the clipboard and says so on the button that did. */
export const copying = (words: Words, of: () => string, kind: string): HTMLButtonElement => {
    const button = glyphButton(COPY, words.copy, kind, () => {
        void navigator.clipboard.writeText(of()).then(
            () => {
                button.classList.add("done");
                button.setAttribute("aria-label", words.copied);
                window.setTimeout(() => {
                    button.classList.remove("done");
                    button.setAttribute("aria-label", words.copy);
                }, COPIED_MS);
            },
            // a page that may not use the clipboard leaves the words there to be selected
            () => undefined,
        );
    });
    button.append(glyphButton(CHECK, "", "", () => undefined).firstElementChild!);
    return button;
};

const code = (body: string, language: string) => (words: Words) =>
    el("figure", { class: language === "" ? "code bare" : "code" }, el("figcaption", {}, el("span", {}, language), copying(words, () => body, "code-copy")), el("pre", { tabindex: 0 }, el("code", {}, body)));

const FENCE = /^( {0,3})(`{3,}|~{3,})\s*([^\s`]*)[^`]*$/;
const HEADING = /^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const RULE = /^ {0,3}(?:(?:-\s*){3,}|(?:\*\s*){3,}|(?:_\s*){3,})$/;
const QUOTE = /^ {0,3}>\s?/;
const ITEM = /^(\s*)(?:([-*+])|(\d{1,9})[.)])\s+(.*)$/;
const TABLE_RULE = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;

const cells = (line: string): string[] =>
    line
        .trim()
        .replace(/^\||(?<!\\)\|$/g, "")
        .split(/(?<!\\)\|/)
        .map((cell) => cell.trim().replaceAll("\\|", "|"));

const paragraph = (lines: readonly string[]) => (): HTMLElement => {
    const node = el("p");
    node.append(...inline(lines.map((line) => line.trimStart()).join("\n")));
    return node;
};

const table = (head: string, rows: readonly string[]) => (): HTMLElement => {
    const row = (line: string, tag: "th" | "td"): HTMLElement => {
        const node = el("tr");
        for (const cell of cells(line)) {
            const each = el(tag);
            each.append(...inline(cell));
            node.append(each);
        }
        return node;
    };
    return el("div", { class: "table", tabindex: 0 }, el("table", {}, el("thead", {}, row(head, "th")), el("tbody", {}, ...rows.map((line) => row(line, "td")))));
};

// A list with what stands under each item, which is read as its own few blocks.
const list = (lines: readonly string[]) => (words: Words): HTMLElement => {
    const first = ITEM.exec(lines[0] ?? "");
    const isNumbered = first?.[3] !== undefined;
    const indent = first?.[1]?.length ?? 0;
    const items: string[][] = [];
    for (const line of lines) {
        const item = ITEM.exec(line);
        if (item !== null && (item[1]?.length ?? 0) <= indent + 1) {
            items.push([item[4] ?? ""]);
        } else {
            items.at(-1)?.push(line.replace(new RegExp(`^\\s{0,${indent + (isNumbered ? 3 : 2)}}`), ""));
        }
    }
    const node = isNumbered ? el("ol", { start: Number(first?.[3] ?? 1) }) : el("ul");
    for (const item of items) {
        const task = /^\[([ xX])\]\s+/.exec(item[0] ?? "");
        const body = blocksOf([(item[0] ?? "").slice(task?.[0].length ?? 0), ...item.slice(1)].join("\n")).map((block) => block.draw(words));
        const entry = el("li", { class: task === null ? undefined : task[1] === " " ? "task" : "task done" });
        // One line of words is the item itself, with no paragraph's room around it.
        entry.append(...body.flatMap((each, index) => (index === 0 && each.tagName === "P" ? [...each.childNodes] : [each])));
        node.append(entry);
    }
    return node;
};

/** A message's source cut into the blocks it is drawn as. */
const blocksOf = (source: string): Blocks => {
    const lines = source.replaceAll("\r\n", "\n").split("\n");
    const blocks: { source: string; draw: (words: Words) => HTMLElement }[] = [];
    let at = 0;
    const until = (from: number, ends: (line: string, index: number) => boolean): number => {
        let to = from;
        while (to < lines.length && !ends(lines[to] ?? "", to)) {
            to += 1;
        }
        return to;
    };
    const add = (to: number, draw: (words: Words) => HTMLElement): void => {
        blocks.push({ source: lines.slice(at, to).join("\n"), draw });
        at = to;
    };
    const isTable = (index: number): boolean => (lines[index] ?? "").includes("|") && TABLE_RULE.test(lines[index + 1] ?? "") && cells(lines[index] ?? "").length === cells(lines[index + 1] ?? "").length;
    const opens = (line: string, index: number): boolean => line.trim() === "" || FENCE.test(line) || HEADING.test(line) || RULE.test(line) || QUOTE.test(line) || ITEM.test(line) || isTable(index);

    while (at < lines.length) {
        const line = lines[at] ?? "";
        const fence = FENCE.exec(line);
        const heading = HEADING.exec(line);
        if (line.trim() === "") {
            at += 1;
        } else if (fence !== null) {
            const [, indent = "", mark = "", language = ""] = fence;
            // One still being written has no end yet, and is code to the end of what there is.
            const end = until(at + 1, (each) => new RegExp(`^ {0,3}${mark[0] === "~" ? "~" : "`"}{${mark.length},}\\s*$`).test(each));
            const body = lines.slice(at + 1, end).map((each) => (each.startsWith(indent) ? each.slice(indent.length) : each));
            add(Math.min(end + 1, lines.length), code(body.join("\n"), language));
        } else if (heading !== null) {
            const [, marks = "#", words = ""] = heading;
            add(at + 1, () => {
                const node = el(marks.length < 3 ? "h3" : "h4");
                node.append(...inline(words));
                return node;
            });
        } else if (RULE.test(line)) {
            add(at + 1, () => el("hr"));
        } else if (QUOTE.test(line)) {
            const end = until(at, (each) => !QUOTE.test(each));
            const inner = lines.slice(at, end).map((each) => each.replace(QUOTE, "")).join("\n");
            add(end, (words) => el("blockquote", {}, ...blocksOf(inner).map((block) => block.draw(words))));
        } else if (ITEM.test(line)) {
            const isNumbered = ITEM.exec(line)?.[3] !== undefined;
            // Ends where a line stands at the margin that is no item of it, an empty line or not before that.
            const end = until(at + 1, (each, index) => {
                const item = ITEM.exec(each);
                if (each.trim() === "") {
                    const next = lines[index + 1] ?? "";
                    return !(/^\s{2,}\S/.test(next) || (ITEM.test(next) && (ITEM.exec(next)?.[3] !== undefined) === isNumbered));
                }
                return item === null ? !/^\s{2,}/.test(each) && ((lines[index - 1] ?? "").trim() === "" || opens(each, index)) : (item[1]?.length ?? 0) < 2 && (item[3] !== undefined) !== isNumbered;
            });
            add(end, list(lines.slice(at, end)));
        } else if (isTable(at)) {
            const end = until(at + 2, (each) => !each.includes("|"));
            add(end, table(line, lines.slice(at + 2, end)));
        } else {
            const end = Math.max(at + 1, until(at + 1, opens));
            add(end, paragraph(lines.slice(at, end)));
        }
    }
    return blocks;
};

/**
 * An answer still being written, without the half of a mark it ends in: a list's next number before there is an item, a word
 * whose bold is not closed yet, an address that is not all there. Drawn as they stand, each would flicker as itself first.
 */
export const soFar = (source: string): string => {
    const lines = source.split("\n");
    if (lines.filter((line) => FENCE.test(line)).length % 2 === 1) {
        return source.replace(/\n {0,3}[`~]{1,2}$/, "");
    }
    const last = (lines.pop() ?? "")
        .replace(/^\s*(?:\d{1,9}[.)]?|[-*+]|#{1,6}|>|`{1,3}[\w-]*|\|)\s*$/, "")
        .replace(/!?\[([^[\]]*)(?:\](?:\([^)]*)?)?$/, "$1")
        .replace(/[*_~`]{1,3}$/, "");
    const closing = [/\*\*/g, /~~/g, /`/g].map((mark) => (last.match(mark)?.length ?? 0) % 2 === 1 ? mark.source.replaceAll("\\", "") : "").join("");
    return [...lines, last + closing].join("\n");
};

/** An answer drawn into `into`, and drawn on as it grows. */
export const markdown = (into: HTMLElement, words: Words) => {
    let drawn: { readonly source: string; readonly node: HTMLElement }[] = [];
    return (source: string): void => {
        const blocks = blocksOf(source);
        const same = blocks.findIndex((block, index) => drawn[index]?.source !== block.source);
        const stands = same === -1 ? blocks.length : same;
        for (const { node } of drawn.slice(stands)) {
            node.remove();
        }
        const fresh = blocks.slice(stands).map((block) => ({ source: block.source, node: block.draw(words) }));
        drawn = [...drawn.slice(0, stands), ...fresh];
        into.append(...fresh.map(({ node }) => node));
    };
};

/** What the visitor wrote: as they typed it, with code and addresses drawn as such. */
export const typed = (into: HTMLElement, source: string, words: Words): void => {
    into.replaceChildren(
        ...source.split(/^(```[^\n`]*\n[\s\S]*?\n```)$/m).flatMap((each): Node[] => {
            const fence = /^```([^\n`]*)\n([\s\S]*?)\n```$/.exec(each);
            if (fence !== null) {
                return [code(fence[2] ?? "", (fence[1] ?? "").trim())(words)];
            }
            const plain = each.replace(/^\n|\n$/g, "");
            return plain === "" ? [] : [el("p", {}, ...(inline(plain, TYPED) as Node[]))];
        }),
    );
};
