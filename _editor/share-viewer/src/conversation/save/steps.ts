import type { TranscriptTool } from "@intentic/sandbox-contract/events/transcript";
import { t } from "@intentic/ui/i18n";
import { type DiffRow, diffRows } from "@intentic/web/features/chat/tools/chatToolDiff";
import { present, readableToolName } from "@intentic/web/features/chat/tools/toolPresentation";

/* A STEP IN A DOCUMENT: one line that says what was done, and under it only what a reader of the document would open. A
   file it read, a search, a page it fetched is that one line: printed whole, the files an agent read bury what it said.
   A command keeps its output, an edit its change, both cut to a screenful; the data has every line. */

export interface SavedStep {
    readonly name: string;
    // What it was about: the agent's own words for a call, else its target.
    readonly about: string | undefined;
    // How it came out, in the few words its card says it in.
    readonly outcome: string | undefined;
    // How many delegations it is under.
    readonly depth: number;
    // Markdown, empty where the line says it all.
    readonly text: string;
}

const MOST_LINES = 60;
const MOST_CHARS = 4000;

// A terminal's colours, which a document would print as noise.
const ANSI = new RegExp(`${String.fromCodePoint(27)}\\[[0-9;?]*[ -/]*[@-~]`, `gu`);

/** Text as a code block, its fence longer than any the text itself holds. */
export const fenced = (text: string, lang = ``): string => {
    const longest = Math.max(2, ...[...text.matchAll(/`{3,}/gu)].map(([run]) => run.length));
    const fence = `\``.repeat(longest + 1);
    return `${fence}${lang}\n${text}\n${fence}`;
};

const screenful = (text: string): string => {
    const lines = text.replaceAll(ANSI, ``).replaceAll(`\r\n`, `\n`).trimEnd().split(`\n`);
    let kept = lines.slice(0, MOST_LINES);
    while (kept.length > 1 && kept.join(`\n`).length > MOST_CHARS) {
        kept = kept.slice(0, Math.floor(kept.length / 2));
    }
    const shown = kept.join(`\n`).slice(0, MOST_CHARS);
    const left = lines.length - kept.length;
    return left === 0 ? shown : `${shown}\n${t(`viewer.save.moreLines`, { count: left }, left)}`;
};

const MARK: Readonly<Record<DiffRow["type"], string>> = { add: `+`, del: `-`, context: ` `, skip: `` };

// Each under its file's name, unless that is what the line above them says.
const changes = (tool: TranscriptTool, about: string | undefined): readonly string[] =>
    (tool.content ?? []).flatMap((entry) =>
        entry.type === `diff`
            ? [...(entry.path === about ? [] : [`\`${entry.path}\``]), fenced(diffRows(entry.oldText, entry.newText).map((row) => `${MARK[row.type]}${row.text}`).join(`\n`), `diff`)]
            : [],
    );

// The calls whose one line says what they did.
const SAID_BY_ITS_LINE: ReadonlySet<TranscriptTool["category"]> = new Set([`read`, `search`, `fetch`]);

const output = (tool: TranscriptTool, delegates: boolean): readonly string[] => {
    const text = (tool.content ?? [])
        .flatMap((entry) => (entry.type === `text` ? [entry.text] : []))
        .join(``)
        .trim();
    if (text === `` || (SAID_BY_ITS_LINE.has(tool.category) && tool.status !== `failed`)) {
        return [];
    }
    // What a subagent answered is prose.
    return [delegates ? screenful(text) : fenced(screenful(text), `text`)];
};

const command = (tool: TranscriptTool): readonly string[] => (tool.category === `execute` && tool.target !== undefined ? [fenced(tool.target, `sh`)] : []);

export const thoughtOf = (thinking: string | undefined, depth = 0): readonly SavedStep[] =>
    thinking === undefined || thinking.trim() === ``
        ? []
        : [{ name: t(`viewer.save.thinking`), about: undefined, outcome: undefined, depth, text: thinking.trim() }];

/** A call, the reasoning it was made on before it, and what a subagent it started did after it. */
export const stepsOf = (tool: TranscriptTool, depth = 0): readonly SavedStep[] => {
    const { summary, delegates } = present(tool);
    const asCommand = command(tool);
    const about = tool.subagent?.description ?? tool.description ?? (asCommand.length > 0 ? undefined : tool.target);
    return [
        ...thoughtOf(tool.thinking, depth),
        {
            name: readableToolName(tool.name) ?? tool.name,
            about,
            outcome: summary,
            depth,
            text: [...asCommand, ...changes(tool, about), ...output(tool, delegates)].join(`\n\n`),
        },
        ...(tool.children ?? []).flatMap((child) => stepsOf(child, depth + 1)),
    ];
};
