import { stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { setImmediate as yieldTurn } from "node:timers/promises";
import { errnoCode, isMissing } from "@intentic/base/errors";
import type { NamedArtifact } from "@intentic/sandbox-contract/text/files/row-artifacts";
import type { TranscriptRow } from "@intentic/sandbox-contract/events/transcript";
import { ARTIFACTS_DIR, artifactPathOf, SHOWN_DIR } from "@intentic/sandbox-contract/text/files/artifacts-dir";
import { fileMentions } from "@intentic/sandbox-contract/text/files/file-mentions";
import type { Logger } from "pino";
import { z } from "zod";
import { opt } from "../../opt.js";
import { cacheFile } from "../../store/open-document.js";
import type { TranscriptRecord } from "../transcript-record.js";
import { madeArtifacts, pathWords } from "./made-artifacts.js";

// WHICH ARTIFACT A MESSAGE NAMES (2026-12-23). An agent leaves its report in the artifacts folder and names it the way
// it has been working with it: by a path from that folder (`blood-port/cut-over.md`), or by the bare name. No file
// search of the code finds either, and by the time a reader follows the link nobody knows which folder was meant. What
// does know is the turn itself, which wrote the file by its full path. So the name is looked up once, as the turn
// settles, among the paths its own work spells out, and the answer is kept on the message (TranscriptRow.artifacts).
//
// The same answers are what the disk clean-up asks before it deletes anything here (`all`): of 241 links in this
// sandbox's chats that led nowhere, every one named a file the week-old sweep had taken while the message still stood.

// Whether a workspace-relative path is there: a file, or a folder.
export type Holds = (path: string) => Promise<boolean>;

// How far back a name's folder is looked for, in rows: a long conversation spells out a folder once and works in it for
// hours, but a name nobody spelled out in this many rows is not worth reading the whole record for.
const LOOK_BACK_ROWS = 300;
// Folders one name is tried in, and names one message is looked up for: bounds on disk reads, far past any real message.
const MAX_PLACES = 60;
const MAX_MENTIONS = 200;
// Of one string in a row, how much is read for paths: a tool's whole output can be megabytes of data.
const MAX_STRING = 200_000;

const endsWithPath = (path: string, tail: string): boolean => path === tail || path.endsWith(`/${tail}`);

const strings = function* (value: unknown): Generator<string> {
    if (typeof value === "string") {
        yield value.slice(0, MAX_STRING);
    } else if (typeof value === "object" && value !== null) {
        for (const child of Object.values(value)) {
            yield* strings(child);
        }
    }
};

// What one row spells out: its paths by file name, the last written first, and the artifact folders among them.
interface RowPaths {
    readonly byName: ReadonlyMap<string, readonly string[]>;
    readonly places: readonly string[];
}

// The folders a path in the artifacts folder says are being worked in: itself, unless it is plainly a file, and every
// one above it; never the artifacts folder itself, where a bare name would be a guess.
const placesOf = (artifact: string): string[] => {
    const places = /\.[A-Za-z]\w*$/.test(artifact) ? [] : [artifact];
    for (let dir = dirname(artifact); dir.startsWith(ARTIFACTS_DIR); dir = dirname(dir)) {
        places.push(dir);
    }
    return places;
};

const readRow = (row: TranscriptRow): RowPaths => {
    const { artifacts: _known, ...said } = row;
    const words = [...strings(said)].flatMap(pathWords).toReversed();
    const places = new Set<string>();
    for (const word of words) {
        const artifact = artifactPathOf(word);
        for (const place of artifact === undefined ? [] : placesOf(artifact)) {
            places.add(place);
        }
    }
    // The sandbox's copy of a picture shown answers for its name only once the file itself is gone.
    const [copies, spelled] = [words.filter((word) => word.startsWith(SHOWN_DIR)), words.filter((word) => !word.startsWith(SHOWN_DIR))];
    return { byName: Map.groupBy(new Set([...spelled, ...copies]), (word) => basename(word)), places: [...places] };
};

// The rows a message is read against, newest first, those of earlier turns only fetched once one of its names needs them.
interface Evidence {
    readonly rows: () => AsyncGenerator<RowPaths>;
}

const evidenceOf = (recent: readonly TranscriptRow[], earlier: () => Promise<readonly TranscriptRow[]>, read: (row: TranscriptRow) => RowPaths): Evidence => ({
    async *rows() {
        for (const row of recent.slice(0, LOOK_BACK_ROWS)) {
            yield read(row);
        }
        for (const row of recent.length >= LOOK_BACK_ROWS ? [] : await earlier()) {
            yield read(row);
        }
    },
});

// What one path the conversation spells out says about a name it ends in: the artifact it is, that the name is a file of
// the code instead, or nothing.
const reading = async (word: string, workspaceRoot: string, holds: Holds): Promise<string | "elsewhere" | undefined> => {
    const artifact = artifactPathOf(word);
    if (artifact !== undefined) {
        return (await holds(artifact)) ? artifact : undefined;
    }
    if (word.startsWith("/")) {
        // A path outside every copy of the workspace (`/tmp/shots/a.png`) may well have been copied into the folder since.
        return word.startsWith(`${workspaceRoot}/`) || word.includes("/worktrees/") ? "elsewhere" : undefined;
    }
    const relative = word.replace(/^(?:\.\/)+/, "");
    if (relative.split("/").includes("..")) {
        return undefined;
    }
    const inFolder = `${ARTIFACTS_DIR}${relative}`;
    if (relative.includes("/") && (await holds(inFolder))) {
        return inFolder;
    }
    return relative.includes("/") && (await holds(relative)) ? "elsewhere" : undefined;
};

// What the conversation last spelled out in full under a name, and the artifact folders it was working in up to there,
// the most recent first.
interface Traced {
    readonly meant: string | "elsewhere" | undefined;
    readonly places: ReadonlySet<string>;
}

const traced = async (relative: string, beside: readonly string[], evidence: Evidence, workspaceRoot: string, holds: Holds): Promise<Traced> => {
    const places = new Set(beside);
    for await (const row of evidence.rows()) {
        const spellings = (row.byName.get(basename(relative)) ?? []).filter((word) => word !== relative && endsWithPath(word, relative));
        for (const word of spellings) {
            const meant = await reading(word, workspaceRoot, holds);
            if (meant !== undefined) {
                return { meant, places };
            }
        }
        for (const place of row.places) {
            places.add(place);
        }
    }
    return { meant: undefined, places };
};

// The artifact one name means. A path that spells the folder out is itself or nothing. Any other is whatever the
// conversation last spelled out in full under that name; failing that, the name in a folder there the conversation
// worked in or that folder's own name, the most recent first; failing that, a path from the artifacts folder itself.
const artifactNamed = async (
    name: string,
    beside: readonly string[],
    evidence: Evidence,
    workspaceRoot: string,
    holds: Holds,
): Promise<string | undefined> => {
    const spelled = artifactPathOf(name);
    if (spelled !== undefined) {
        return (await holds(spelled)) ? spelled : undefined;
    }
    const relative = name.replace(/^\.\//, "");
    if (/^[/~]/.test(relative) || relative.split("/").includes("..")) {
        return undefined;
    }
    const { meant, places } = await traced(relative, beside, evidence, workspaceRoot, holds);
    if (meant !== undefined) {
        return meant === "elsewhere" ? undefined : meant;
    }
    const inPlaces = [...places].slice(0, MAX_PLACES).map((place) => (endsWithPath(place, relative) ? place : `${place}/${relative}`));
    const tried = [...inPlaces, ...(relative.includes("/") ? [`${ARTIFACTS_DIR}${relative}`] : [])];
    for (const path of tried) {
        if (await holds(path)) {
            return path;
        }
    }
    return undefined;
};

const artifactsOf = async (text: string, evidence: Evidence, workspaceRoot: string, holds: Holds): Promise<NamedArtifact[]> => {
    // Paths before bare names: the folder of a report a message links is the likeliest home of the one it names beside it.
    const mentions = fileMentions(text)
        .slice(0, MAX_MENTIONS)
        .toSorted((a, b) => Number(b.includes("/")) - Number(a.includes("/")));
    const named: NamedArtifact[] = [];
    for (const name of mentions) {
        const path = await artifactNamed(name, named.flatMap((artifact) => placesOf(artifact.path)), evidence, workspaceRoot, holds);
        if (path !== undefined) {
            named.push({ name, path });
        }
    }
    return named;
};

/**
 * The artifacts each of `rows` names, in their order; a row that is not the agent's own words names none. `earlier` is
 * the conversation before them, newest row first, asked for only when a name is not settled by the rows themselves.
 */
export const nameArtifacts = async (
    rows: readonly TranscriptRow[],
    earlier: () => Promise<readonly TranscriptRow[]>,
    workspaceRoot: string,
    holds: Holds,
): Promise<readonly (readonly NamedArtifact[])[]> => {
    const read = new Map<TranscriptRow, RowPaths>();
    const readOnce = (row: TranscriptRow): RowPaths => {
        const known = read.get(row) ?? readRow(row);
        read.set(row, known);
        return known;
    };
    let before: Promise<readonly TranscriptRow[]> | undefined;
    const known = new Map<string, Promise<boolean>>();
    const holdsOnce: Holds = (path) => {
        const answer = known.get(path) ?? holds(path);
        known.set(path, answer);
        return answer;
    };
    const named: NamedArtifact[][] = [];
    for (const [index, row] of rows.entries()) {
        const evidence = evidenceOf(rows.slice(Math.max(0, index + 1 - LOOK_BACK_ROWS), index + 1).toReversed(), () => (before ??= earlier()), readOnce);
        named.push(row.role === "assistant" && row.text !== "" ? await artifactsOf(row.text, evidence, workspaceRoot, holdsOnce) : []);
    }
    return named;
};

// What each conversation's messages name, as last read from its record, and the record it was read from.
const KeptSchema = z.record(z.string(), z.object({ version: z.number(), names: z.array(z.string()) }));
type Kept = z.infer<typeof KeptSchema>;

// Conversations read between two writes of the cache, so a daemon that stops mid-pass carries on near where it was.
const KEEP_EVERY = 200;

export interface NamedArtifacts {
    /** What each of a settling turn's rows names, looked for in the turn, then in the conversation before it. Never rejects. */
    readonly inTurn: (conversationId: string, rows: readonly TranscriptRow[]) => Promise<readonly (readonly NamedArtifact[])[]>;
    /** The files for a person to open that a settling turn left there, named or not (made-artifacts.ts). Never rejects. */
    readonly madeIn: (conversationId: string, rows: readonly TranscriptRow[]) => Promise<readonly string[]>;
    /**
     * Every workspace path in the artifacts folder that one of the owner's conversations shows: named by a message, or
     * listed under the turn that made it. A subagent's own do not count: its report reaches the reader through the
     * conversation that asked for it. Reads only the records that changed since it was last asked; the first time, that is
     * all of them.
     */
    readonly all: () => Promise<ReadonlySet<string>>;
}

export const createNamedArtifacts = (deps: {
    readonly historyRoot: string;
    readonly workspaceRoot: string;
    readonly record: Pick<TranscriptRecord, "findBack" | "rows" | "size"> & { readonly stored: (conversationId: string) => Promise<readonly string[]> };
    // Every conversation there is, archived ones too, with the one that started it where another agent did.
    readonly roster: () => readonly { readonly id: string; readonly parent?: string | undefined }[];
    readonly logger: Logger;
}): NamedArtifacts => {
    const { record, historyRoot, workspaceRoot } = deps;
    const holds: Holds = async (path) => {
        try {
            await stat(join(workspaceRoot, path));
            return true;
        } catch (error) {
            // A path too long for the disk is one no file has. Any other failure is no answer, and must not read as "not
            // there": the clean-up deletes what nothing names.
            if (isMissing(error) || errnoCode(error) === "ENAMETOOLONG") {
                return false;
            }
            throw error;
        }
    };
    const kept = cacheFile<Kept>(join(historyRoot, "named-artifacts.json"), {
        parse: (raw) => KeptSchema.safeParse(raw).data ?? {},
        fallback: () => ({}),
    });

    const recentRows = async (conversationId: string): Promise<readonly TranscriptRow[]> => {
        const rows: TranscriptRow[] = [];
        await record.findBack(conversationId, (row) => rows.push(row) >= LOOK_BACK_ROWS);
        return rows;
    };

    // Looked up again even where the turn did: a file the turn's background job wrote after it is named all the same, and
    // messages from before the sandbox looked carry nothing.
    const namesIn = async (conversationId: string): Promise<string[]> => {
        const lines = await record.stored(conversationId);
        if (!lines.some((line) => line.includes(ARTIFACTS_DIR))) {
            return [];
        }
        const rows = await record.rows(conversationId);
        const looked = await nameArtifacts(rows, async () => [], workspaceRoot, holds);
        const noted = rows.flatMap((row) => row.artifacts ?? []);
        const made = rows.flatMap((row) => row.made ?? []);
        return [...new Set([...[...noted, ...looked.flat()].map((artifact) => artifact.path), ...made])].toSorted();
    };

    const readAll = async (): Promise<ReadonlySet<string>> => {
        const before = await kept.read();
        const now: Record<string, Kept[string]> = {};
        let read = 0;
        for (const { id, parent } of deps.roster()) {
            const version = parent === undefined ? await record.size(id) : undefined;
            if (version === undefined) {
                continue;
            }
            const known = before[id];
            if (known?.version === version) {
                now[id] = known;
                continue;
            }
            now[id] = { version, names: await namesIn(id) };
            read += 1;
            if (read % KEEP_EVERY === 0) {
                await kept.update(() => ({ ...before, ...now }));
            }
            await yieldTurn();
        }
        if (read > 0 || Object.keys(before).length !== Object.keys(now).length) {
            await kept.update(() => now);
        }
        deps.logger.debug({ ...opt("read", read === 0 ? undefined : read), conversations: Object.keys(now).length }, "named artifacts: read from the records");
        return new Set(Object.values(now).flatMap(({ names }) => names));
    };

    let pass: Promise<ReadonlySet<string>> | undefined;
    return {
        inTurn: async (conversationId, rows) => {
            try {
                return await nameArtifacts(rows, () => recentRows(conversationId), workspaceRoot, holds);
            } catch (error) {
                deps.logger.warn({ err: error, conversationId }, "named artifacts: a turn's names could not be looked up");
                return [];
            }
        },
        madeIn: async (conversationId, rows) => {
            try {
                return await madeArtifacts(rows, workspaceRoot);
            } catch (error) {
                deps.logger.warn({ err: error, conversationId }, "named artifacts: what a turn left in the folder could not be looked up");
                return [];
            }
        },
        all: () => {
            pass ??= readAll().finally(() => {
                pass = undefined;
            });
            return pass;
        },
    };
};
