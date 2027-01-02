import { t } from "@intentic/ui/i18n";
import type { SavedEntry, SavedPart } from "./entries";
import type { SavedStep } from "./steps";
import { plainMarkdown, withHeadingsFrom } from "./words";

/* THE CONVERSATION AS MARKDOWN, for a file, and for the clipboard of somebody who will paste it into a document or hand it
   to an agent: a heading per speaker, each prompt quoted line for line. Quoted, since a prompt is whatever a person typed:
   a fence one pasted half of would otherwise run to the end of the file. */

export interface MarkdownOptions {
    // Where a picture or a page stands beside the file, where it comes along; the clipboard takes no files.
    readonly beside?: ((path: string) => string | undefined) | undefined;
    readonly called: (path: string) => string;
}

const quoted = (text: string): string =>
    text
        .split(`\n`)
        .map((line) => (line.trim() === `` ? `>` : `> ${line}`))
        .join(`\n`);

// Lines typed one under another are one paragraph to Markdown, unless each ends in two spaces.
const typedLines = (text: string): string =>
    /^\s*(?:```|~~~|\|)/mu.test(text)
        ? text
        : text
              .split(`\n`)
              .map((line, index, lines) => (line.trim() !== `` && (lines[index + 1] ?? ``).trim() !== `` ? `${line.trimEnd()}  ` : line.trimEnd()))
              .join(`\n`);

const codeSpan = (text: string): string => (text.includes(`\``) ? `\`\` ${text} \`\`` : `\`${text}\``);

const stepWords = ({ name, about, outcome, depth, text }: SavedStep): string => {
    const head = [`**${name}**`, ...(about === undefined ? [] : [codeSpan(about.replaceAll(/\s+/gu, ` `))]), ...(outcome === undefined ? [] : [outcome])].join(` · `);
    return [`${`↳ `.repeat(depth)}${head}`, ...(text === `` ? [] : [plainMarkdown(text)])].join(`\n\n`);
};

const link = (text: string, address: string): string => `[${text.replaceAll(/[[\]]/gu, `\\$&`)}](${address})`;

const partWords = (part: SavedPart, { beside, called }: MarkdownOptions): string => {
    switch (part.kind) {
        case `words`:
            return part.typed ? typedLines(part.text.trim()) : withHeadingsFrom(plainMarkdown(part.text), 3);
        case `step`:
            return stepWords(part.step);
        case `aside`:
            return `*${part.text}*`;
        case `page`: {
            const at = beside?.(part.path);
            return at === undefined ? `*${t(`viewer.save.pageNamed`, { title: part.title })}*` : link(part.title, at);
        }
        default:
            return part.paths
                .map((path) => {
                    const at = beside?.(path);
                    return at === undefined ? `*${t(`viewer.save.pictureNamed`, { name: called(path) })}*` : `!${link(called(path), at)}`;
                })
                .join(`\n\n`);
    }
};

/** One speaker's words, without the line that names them: an answer copied by itself. */
export const entryMarkdown = (entry: SavedEntry, options: MarkdownOptions): string => {
    const text = entry.parts
        .map((part) => partWords(part, options))
        .filter((words) => words !== ``)
        .join(`\n\n`);
    return entry.speaker === `agent` ? text : quoted(text);
};

export const conversationMarkdown = (
    { title, facts, entries }: { readonly title: string; readonly facts: string; readonly entries: readonly SavedEntry[] },
    options: MarkdownOptions,
): string => `${[`# ${title.replaceAll(/\s+/gu, ` `)}`, facts, ...entries.map((entry) => `## ${entry.name}\n\n${entryMarkdown(entry, options)}`)].join(`\n\n`)}\n`;
