/* `fileq read <file>` (also the default command): one file as markdown — a capsule line saying what happened, the content up to a token budget; `--plain` is the body alone, whole, for a program (git's textconv) rather than an agent. */
import { existsSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { type ErrorCode, failure, shellWord } from "@intentic/agent-cli/errors";
import { countParser } from "@intentic/agent-cli/flags";
import { capsule, clip, type Whole } from "@intentic/agent-cli/output";
import { estimateTokens } from "@intentic/base/format";
import { buildCommand, type CommandContext } from "@stricli/core";
import { deriverStamp } from "../lib/derivers/deriver.js";
import type { Outcome } from "../lib/derive.js";
import { workspaceRoot } from "../lib/env.js";

interface ReadFlags {
    readonly budget: number;
    readonly json: boolean;
    readonly plain: boolean;
}

export const readCommand = buildCommand({
    docs: { brief: "One file as clean markdown: budgeted on stdout, whole in its sidecar" },
    parameters: {
        flags: {
            budget: { kind: "parsed", parse: countParser, default: "4000", brief: "Max stdout tokens; 0 prints only the capsule" },
            json: { kind: "boolean", default: false, brief: "Machine-readable result on stdout" },
            plain: { kind: "boolean", default: false, brief: "The markdown alone, whole and unbudgeted (git textconv)" },
        },
        positional: {
            kind: "tuple",
            parameters: [{ parse: String, brief: "The file to read (relative paths resolve against the cwd)", placeholder: "file" }],
        },
    },
    async func(this: CommandContext, flags: ReadFlags, file: string) {
        const derive = await import("../lib/derive.js");
        const absPath = resolve(file);
        const root = workspaceRoot();
        const result = root === undefined ? await readOutsideWorkspace(derive, undefined, absPath, flags.plain) : await readInWorkspace(derive, root, absPath, flags.plain);
        if (result === undefined) {
            process.exitCode = 1;
            return;
        }
        if (flags.plain) {
            this.process.stdout.write(result.body === "" ? "" : `${result.body}\n`);
            return;
        }
        if (flags.json) {
            this.process.stdout.write(
                `${JSON.stringify({ file: absPath, format: result.format, deriver: result.deriver, tokens: result.tokens, path: result.savedPath, source: result.source, notes: result.notes })}\n`,
            );
            return;
        }
        const fields = [result.title ?? basename(absPath), result.format, `${result.tokens} tokens`, result.source];
        const notes = result.savedPath === undefined ? [...result.notes, "nothing saved: the rendering cache could not be written"] : result.notes;
        this.process.stdout.write(capsule("fileq", fields, notes));
        if (result.savedPath !== undefined) {
            this.process.stdout.write(`saved: ${result.savedPath}\n`);
        }
        if (flags.budget > 0 && result.body !== "") {
            const { body, whole } = printable(result, absPath);
            this.process.stdout.write("---\n");
            this.process.stdout.write(withFinalNewline(clip(body, flags.budget, whole, body === result.body ? result.tokens : undefined)));
        }
    },
});

interface ReadResult {
    readonly format: string;
    // The reader's stamp (`docx v1`), the same one a sidecar's front matter names, so a caller can keep it beside the text.
    readonly deriver: string;
    readonly body: string;
    readonly tokens: number;
    /** The file holding the whole rendering; undefined when the cache could not be written. */
    readonly savedPath: string | undefined;
    readonly savedBody: string | undefined;
    readonly firstLine: number | undefined;
    readonly source: "derived" | "fresh";
    readonly title?: string | undefined;
    readonly notes: string[];
}

type DeriveModule = typeof import("../lib/derive.js");

const readInWorkspace = async (derive: DeriveModule, root: string, absPath: string, plain: boolean): Promise<ReadResult | undefined> => {
    const outcome = await derive.ensureSidecar(root, absPath);
    // A path the shadow tree refuses (an agent's worktree, the reference shelf) is still a file someone may read: it
    // gets no sidecar, only the content cache, like a file outside the workspace.
    if (outcome.kind === "skipped" && (outcome.reason === "outside-workspace" || outcome.reason === "ignored-path")) {
        return readOutsideWorkspace(derive, root, absPath, plain);
    }
    return fromOutcome(derive, outcome, absPath);
};

const fromOutcome = async (derive: DeriveModule, outcome: Outcome, absPath: string): Promise<ReadResult | undefined> => {
    switch (outcome.kind) {
        case "derived":
        case "fresh":
            return {
                format: outcome.format,
                deriver: deriverStamp(derive.DERIVERS[outcome.format]),
                body: outcome.body,
                tokens: outcome.tokens,
                savedPath: outcome.sidecarPath,
                savedBody: outcome.savedBody,
                firstLine: outcome.firstLine,
                source: outcome.kind,
                title: outcome.kind === "derived" ? outcome.doc.title : undefined,
                notes: outcome.kind === "derived" ? outcome.doc.notes : [],
            };
        case "removed":
        case "skipped": {
            const reason = outcome.kind === "removed" ? "missing" : outcome.reason;
            process.stdout.write(await refusal(outcome.relPath, absPath, reason));
            return undefined;
        }
    }
};

// Why a read failed, as a code and the step that gets further. The reasons are derive.ts's: `missing`, `unsupported`,
// `too-large (N MB)`, `unreadable (EACCES)`, `derive-failed (docx): …`. The daemon reads the reason back off the
// error line's `cannot read <path>: ` (_sandbox/sandbox/src/derived/derived-blob.ts), so that wording stays.
const refusal = async (shown: string, absPath: string, reason: string): Promise<string> => {
    const [code, next] = await refusalKind(absPath, reason);
    return failure("fileq", code, `cannot read ${shown}: ${reason}`, next);
};

const refusalKind = async (absPath: string, reason: string): Promise<readonly [ErrorCode, string | undefined]> => {
    if (reason === "missing") {
        return ["not_found", `ls ${shellWord(dirname(absPath))}`];
    }
    if (reason === "unsupported") {
        return ["unsupported", "fileq --help lists the formats it reads; read a text file directly"];
    }
    if (reason.startsWith("too-large")) {
        return ["too_large", undefined];
    }
    if (reason.startsWith("unreadable")) {
        return ["unreadable", `ls -l ${shellWord(absPath)}`];
    }
    // A document that will not open: a check names what is wrong with it (damaged, password-protected), and is loaded
    // only on this path.
    const failed = /^derive-failed \((\w+)\)/.exec(reason)?.[1];
    const { CHECKABLE } = await import("../lib/check/check.js");
    return ["unreadable", CHECKABLE.some((format) => format === failed) ? `fileq check ${shellWord(absPath)}` : undefined];
};

// A file outside the workspace has no sidecar: the content cache alone keeps its rendering, and its entry is what `saved:`
// names, so git's textconv reading the same blob twice derives it once.
const readOutsideWorkspace = async (derive: DeriveModule, root: string | undefined, absPath: string, plain: boolean): Promise<ReadResult | undefined> => {
    const outcome = await derive.renderByContent(root, absPath);
    if (outcome.kind === "failed") {
        // The content cache cannot tell a missing file from one in no format it reads; the file system can.
        const reason = outcome.reason === "unsupported or missing" ? (existsSync(absPath) ? "unsupported" : "missing") : outcome.reason;
        process.stdout.write(await refusal(absPath, absPath, reason));
        return undefined;
    }
    return {
        format: outcome.format,
        deriver: deriverStamp(derive.DERIVERS[outcome.format]),
        body: outcome.doc.markdown,
        tokens: plain ? 0 : estimateTokens(outcome.doc.markdown),
        savedPath: outcome.cachedPath,
        savedBody: outcome.savedBody,
        firstLine: outcome.firstLine,
        source: outcome.kind,
        title: outcome.doc.title,
        notes: outcome.doc.notes,
    };
};

interface Printable {
    readonly body: string;
    readonly whole: Whole;
}

// The body to print and where its continuation is read: uses the exact saved body and firstLine already captured
// during read/write instead of re-reading the saved file from disk; falls back to `--plain` when nothing was saved.
const printable = (result: ReadResult, absPath: string): Printable => {
    if (result.savedPath === undefined || result.savedBody === undefined || result.firstLine === undefined) {
        return { body: result.body, whole: { command: `fileq read --plain ${shellWord(absPath)}` } };
    }
    return { body: result.savedBody, whole: { file: result.savedPath, firstLine: result.firstLine } };
};

// A document's last line is content, and a sidecar body need not end in a newline; a clipped one already does.
const withFinalNewline = (text: string): string => (text.endsWith("\n") ? text : `${text}\n`);
