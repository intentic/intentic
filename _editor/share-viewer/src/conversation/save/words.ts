import { figureNumber } from "@intentic/ui";
import { type Figure, lexBlocks, splitFigureSegments } from "@intentic/ui/markdown";
import { fenced } from "./steps";

// An answer's Markdown as a document can hold it: the figures this app draws written out as what they say, and nothing in
// one message left open that would swallow the next.

const cell = (text: string): string => text.replaceAll(`|`, `\\|`).replaceAll(/\s+/gu, ` `);

// The figures are this app's own fences (figures.ts), JSON to any other reader.
const figureWords = (figure: Figure): string => {
    switch (figure.kind) {
        case `mermaid`:
            // Other readers draw these too.
            return fenced(figure.code, `mermaid`);
        case `bars`:
            return [
                `| ${cell(figure.title ?? ``)} | |`,
                `| --- | ---: |`,
                ...figure.items.map((item) => `| ${cell(item.label)} | ${cell(item.display ?? figureNumber(item.value))} |`),
            ].join(`\n`);
        case `stats`:
            return figure.items.map((item) => `- **${item.value}** ${item.label}${item.note === undefined ? `` : ` (${item.note})`}`).join(`\n`);
        default: {
            const label = new Map(figure.nodes.map((node) => [node.id, node.label]));
            const lines = figure.nodes.flatMap((node) => {
                const to = figure.edges.filter((edge) => edge.from === node.id).map((edge) => label.get(edge.to) ?? edge.to);
                const named = `${node.label}${node.note === undefined ? `` : ` (${node.note})`}`;
                const reached = figure.edges.some((edge) => edge.to === node.id);
                return to.length > 0 ? [`- ${named} → ${to.join(`, `)}`] : reached && node.note === undefined ? [] : [`- ${named}`];
            });
            return [...(figure.title === undefined ? [] : [`**${figure.title}**`, ``]), ...lines].join(`\n`);
        }
    }
};

// A block left open at the message's end: an answer stopped while it wrote code. Whatever follows would be read as more.
const OPENED = /^ {0,3}(`{3,}|~{3,})/u;
const closed = (text: string): string => {
    const last = lexBlocks(text)?.findLast((token) => token.type !== `space`);
    const fence = last?.type === `code` ? OPENED.exec(last.raw)?.[1] : undefined;
    if (last === undefined || fence === undefined) {
        return text;
    }
    const ending = last.raw.trimEnd().split(`\n`).slice(1).at(-1)?.trim() ?? ``;
    return ending.length >= fence.length && ending === fence[0]!.repeat(ending.length) ? text : `${text.trimEnd()}\n${fence}`;
};

/** A message's Markdown, for any reader of Markdown. */
export const plainMarkdown = (source: string): string =>
    splitFigureSegments(source)
        .map((segment) => (segment.kind === `prose` ? closed(segment.text).trim() : figureWords(segment.figure)))
        .filter((text) => text !== ``)
        .join(`\n\n`);

const HASHES = /^ {0,3}(#{1,6})(?=[ \t]|$)/u;
const UNDERLINED = /\n {0,3}(=+|-+)[ \t]*(?=\n|$)/u;

/** The same with its largest heading no larger than `top`, so a message's own stand under the line that says who wrote it. */
export const withHeadingsFrom = (source: string, top: number): string => {
    const tokens = lexBlocks(source);
    // A heading underlined rather than marked has only two levels.
    const levelOf = (raw: string): number => HASHES.exec(raw)?.[1]?.length ?? (UNDERLINED.exec(raw)?.[1]?.startsWith(`=`) === true ? 1 : 2);
    const levels = tokens?.flatMap((token) => (token.type === `heading` ? [levelOf(token.raw)] : [])) ?? [];
    const by = top - Math.min(top, ...levels);
    if (tokens === undefined || by === 0) {
        return source;
    }
    return tokens
        .map((token) => {
            if (token.type !== `heading`) {
                return token.raw;
            }
            const words = HASHES.test(token.raw) ? token.raw.replace(HASHES, ``) : token.raw.replace(UNDERLINED, ``);
            return `${`#`.repeat(Math.min(6, levelOf(token.raw) + by))} ${words.trimStart()}`;
        })
        .join(``);
};
