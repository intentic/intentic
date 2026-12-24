import type { Dirent } from "node:fs";
import { lstat, readdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { TranscriptRow, TranscriptTool } from "@intentic/sandbox-contract/events/transcript";
import { leftKindOf } from "@intentic/sandbox-contract/text/documents";
import { ARTIFACTS_DIR, artifactPathOf, isFiledArtifact } from "@intentic/sandbox-contract/text/files/artifacts-dir";
import { IGNORED_DIRS } from "@intentic/workspace-ignore";

// WHAT A TURN LEFT IN THE ARTIFACTS FOLDER (2026-12-23). An agent's report, video or pictures go there, and a reader
// learned of them only from its words: over three months, 41 of the 80 turns that left something there closed on a
// message that named none of it (an answer to an end-of-turn check came after the one that did, or the work was
// described and its files were not). So the turn's files are read off the disk as it settles and kept on its last row
// (TranscriptRow.made), for the chat to list under the answer.
//
// The folder is one for every conversation, and several work in it at once, so a file that changed during a turn is not
// yet the turn's. It is when a call was given that very path, or was running as the file changed and either worked in
// its folder or said its path in what it printed. Replayed over the records of 778 conversations it finds the turn of
// 579 of the 653 files standing there (no record says a word of the rest), 561 of them in one conversation only.

// The calls that can leave a file behind; a read or a search names paths all day and writes none.
const WRITERS: ReadonlySet<string | undefined> = new Set(["execute", "edit", "move", "other"]);
// How far a call's recorded times may be off its file's: it is written down as it is heard of, not as it runs.
const SLACK_MS = 1_500;
// Of what one call was given or printed, how much is read for paths: both can be megabytes of data.
const MAX_GIVEN = 200_000;
const MAX_PRINTED = 60_000;
// Files looked at in the folders a turn worked in, and files one turn is said to have left: far past any real report.
const MAX_LOOKED_AT = 5_000;
const MAX_MADE = 60;

// A path as it stands in a command or its output, starting only where a word does.
// So a long word with no slash in it (base64) is read once.
const PATH_WORD = /(?<![\w.@+~/-])[\w.@+~-]*(?:\/[\w.@+~-]+)+/g;
/** Every path a text spells, a sentence's closing dots left off. */
export const pathWords = (text: string): string[] => [...text.matchAll(PATH_WORD)].map(([word]) => word.replace(/\.+$/, ""));
// The folder on its own (`cd …/records/artifacts`, `A=…/records/artifacts/`): what follows is spelled from it.
const FOLDER_ALONE = /records\/artifacts\/?(?![\w/.-])/;
const FROM_VARIABLE = /\$\{?\w+\}?\/([\w.@+~/-]+)/g;
const NAME = /[\w.@+~-]+/g;

// One call, as evidence of what it wrote. Every path here is from the artifacts folder.
interface Reading {
    readonly from: number;
    readonly until: number;
    readonly given: ReadonlySet<string>;
    readonly printed: ReadonlySet<string>;
}

const folderOf = (path: string): string => (path.includes("/") ? dirname(path) : "");
const isWithin = (path: string, folder: string): boolean => path.startsWith(`${folder}/`);

const spelledIn = (text: string): string[] =>
    pathWords(text).flatMap((word) => {
        const path = artifactPathOf(word);
        return path === undefined ? [] : [path.slice(ARTIFACTS_DIR.length)];
    });

// What a command says of the folder by a variable, or by a name that stands in it, once the turn has pointed at it.
const spelledFromFolder = (text: string, names: ReadonlySet<string>): string[] => [
    ...[...text.matchAll(FROM_VARIABLE)].map(([, path]) => (path ?? "").replace(/[./]+$/, "")).filter((path) => !path.split("/").includes("..")),
    ...[...text.matchAll(NAME)].map(([name]) => name).filter((name) => names.has(name)),
];

const givenTo = (tool: TranscriptTool): string =>
    [tool.target, tool.input, ...(tool.locations ?? []).map((location) => location.path)]
        .filter((text) => text !== undefined)
        .join("\n")
        .slice(0, MAX_GIVEN);

// Another tool's answer (a listing, a search) names files it only looked at; a command's names what it wrote.
const printedBy = (tool: TranscriptTool): string[] =>
    tool.category === "other" ? [] : (tool.content ?? []).flatMap((entry) => (entry.type === "text" ? spelledIn(entry.text.slice(-MAX_PRINTED)) : []));

const readCalls = (calls: readonly TranscriptTool[], names: ReadonlySet<string>, now: number): Reading[] => {
    let pointedAt = false;
    return calls.map((tool) => {
        const text = givenTo(tool);
        pointedAt ||= FOLDER_ALONE.test(text);
        return {
            // A call with no times on record covers no moment; the paths it was given still count.
            from: (tool.startedAt ?? Number.POSITIVE_INFINITY) - SLACK_MS,
            until: (tool.endedAt ?? now) + SLACK_MS,
            given: new Set([...spelledIn(text), ...(pointedAt ? spelledFromFolder(text, names) : [])].filter((path) => path !== "")),
            printed: new Set(printedBy(tool)),
        };
    });
};

const covers = (call: Reading, path: string, at: number): boolean =>
    at >= call.from &&
    at <= call.until &&
    (call.printed.has(path) || [...call.given].some((given) => isWithin(path, given) || (folderOf(given) !== "" && folderOf(given) === folderOf(path))));

const callsOf = (tools: readonly TranscriptTool[]): TranscriptTool[] => tools.flatMap((tool) => [tool, ...callsOf(tool.children ?? [])]);

// Most paths a command spells are files, or are gone: neither is a folder to look in.
const entriesOf = async (folder: string): Promise<readonly Dirent[]> => {
    try {
        return await readdir(folder, { withFileTypes: true });
    } catch {
        // allow(silent-catch): a folder that cannot be listed shows nothing to say was made in it.
        return [];
    }
};

const changedAt = async (path: string): Promise<number | undefined> => {
    try {
        const file = await lstat(path);
        // ctime, not mtime: a file moved into place keeps its mtime, and a copy may be told to.
        return file.isFile() ? file.ctimeMs : undefined;
    } catch {
        // allow(silent-catch): a path that is not there is no file the turn left.
        return undefined;
    }
};

// The files a person opens at or under a path from the artifacts folder, dependencies and hidden folders left out.
const openableUnder = async (root: string, path: string, deep: boolean, into: Set<string>): Promise<void> => {
    if (isFiledArtifact(`${ARTIFACTS_DIR}${path}/`)) {
        return;
    }
    for (const entry of await entriesOf(join(root, path))) {
        const at = `${path}/${entry.name}`;
        if (into.size >= MAX_LOOKED_AT) {
            return;
        }
        if (entry.isFile() && leftKindOf(`${ARTIFACTS_DIR}${at}`) !== undefined) {
            into.add(at);
        } else if (deep && entry.isDirectory() && !entry.name.startsWith(".") && !IGNORED_DIRS.has(entry.name)) {
            await openableUnder(root, at, deep, into);
        }
    }
};

const candidatesOf = async (root: string, calls: readonly Reading[]): Promise<ReadonlySet<string>> => {
    const spelled = new Set(calls.flatMap((call) => [...call.given]));
    const files = new Set([...spelled, ...calls.flatMap((call) => [...call.printed])].filter((path) => leftKindOf(`${ARTIFACTS_DIR}${path}`) !== undefined));
    for (const path of spelled) {
        await openableUnder(root, path, true, files);
    }
    for (const folder of new Set([...spelled].map(folderOf))) {
        if (folder !== "" && !spelled.has(folder)) {
            await openableUnder(root, folder, false, files);
        }
    }
    return files;
};

// When a turn began: its message sent, or its first row or call where that is not on record. Never, where nothing says.
const startOf = (rows: readonly TranscriptRow[], calls: readonly TranscriptTool[]): number =>
    Math.min(...[...rows.map((row) => row.sentAt ?? row.openedAt), ...calls.map((tool) => tool.startedAt)].map((at) => at ?? Number.POSITIVE_INFINITY));

/** The files for a person to open that a turn's calls left in the artifacts folder, by workspace path, the last written last. */
export const madeArtifacts = async (rows: readonly TranscriptRow[], workspaceRoot: string, now = Date.now()): Promise<string[]> => {
    const calls = rows.flatMap((row) => callsOf(row.tools ?? [])).filter((tool) => WRITERS.has(tool.category));
    if (!calls.some((tool) => givenTo(tool).includes(ARTIFACTS_DIR.slice(0, -1)) || printedBy(tool).length > 0)) {
        return [];
    }
    const root = join(workspaceRoot, ARTIFACTS_DIR);
    const read = readCalls(calls, new Set((await entriesOf(root)).map((entry) => entry.name)), now);
    const from = startOf(rows, calls) - SLACK_MS;
    const looked = await Promise.all([...(await candidatesOf(root, read))].map(async (path) => ({ path, at: (await changedAt(join(root, path))) ?? 0 })));
    return looked
        .filter(({ path, at }) => at >= from && at <= now + SLACK_MS && read.some((call) => call.given.has(path) || covers(call, path, at)))
        .toSorted((a, b) => a.at - b.at)
        .slice(-MAX_MADE)
        .map(({ path }) => `${ARTIFACTS_DIR}${path}`);
};
