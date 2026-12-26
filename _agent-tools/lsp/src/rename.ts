import { readFileSync, writeFileSync } from "node:fs";
import { dirname, extname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { escapeRegExp } from "@intentic/base/escape";
import { findTsconfig } from "./project.js";
import { LspSession } from "./lsp-rpc.js";
import { compilerExePath } from "./compiler.js";

// Project-wide rename via the native compiler's language server, the same edit VS Code runs.
// The CLI names a symbol, not a position: the outline's first matching declaration anchors it, or else a lexical scan
// offers word-boundary candidates in order.
// The server refusing every candidate is the honest answer: nothing by that name can be renamed here.

export interface RenameResult {
    readonly changedFiles: readonly string[];
    readonly edits: number;
}

const REQUEST_TIMEOUT_MS = 60_000;
// Cap on lexical-scan candidates tried before giving up on a name-dense file.
const MAX_CANDIDATES = 20;

interface Position {
    readonly line: number;
    readonly character: number;
}
interface Range {
    readonly start: Position;
    readonly end: Position;
}
interface DocumentSymbol {
    readonly name: string;
    readonly selectionRange: Range;
    readonly children?: readonly DocumentSymbol[];
}
interface TextEdit {
    readonly range: Range;
    readonly newText: string;
}
interface WorkspaceEdit {
    readonly changes?: Record<string, readonly TextEdit[]>;
    readonly documentChanges?: readonly { readonly textDocument?: { readonly uri: string }; readonly edits?: readonly TextEdit[] }[];
}

const LANGUAGE_IDS: Record<string, string> = {
    ".ts": "typescript",
    ".mts": "typescript",
    ".cts": "typescript",
    ".tsx": "typescriptreact",
    ".js": "javascript",
    ".mjs": "javascript",
    ".cjs": "javascript",
    ".jsx": "javascriptreact",
};

// LSP positions are UTF-16 line/character pairs; JS strings are UTF-16 too, so this is plain counting.
const lineStartsOf = (text: string): number[] => {
    const starts = [0];
    for (let next = text.indexOf("\n"); next !== -1; next = text.indexOf("\n", next + 1)) {
        starts.push(next + 1);
    }
    return starts;
};

const positionOf = (text: string, offset: number): Position => {
    let line = 0;
    let lineStart = 0;
    for (let i = text.indexOf("\n"); i !== -1 && i < offset; i = text.indexOf("\n", i + 1)) {
        line += 1;
        lineStart = i + 1;
    }
    return { line, character: offset - lineStart };
};

// Document order, declarations before members; returns the first declaration matching `name`.
const symbolPosition = (symbols: readonly DocumentSymbol[], name: string): Position | undefined => {
    for (const symbol of symbols) {
        // A quoted or computed property name won't string-match here; the lexical fallback covers it.
        if (symbol.name === name) {
            return symbol.selectionRange.start;
        }
        const inChildren = symbolPosition(symbol.children ?? [], name);
        if (inChildren !== undefined) {
            return inChildren;
        }
    }
    return undefined;
};

// Word-boundary occurrences of `name`: candidates offered to the server when the outline has no anchor.
const lexicalCandidates = (text: string, name: string): Position[] => {
    const positions: Position[] = [];
    const escaped = escapeRegExp(name);
    const pattern = new RegExp(`(?<![\\p{ID_Continue}$])${escaped}(?![\\p{ID_Continue}$])`, "gu");
    for (let match = pattern.exec(text); match !== null && positions.length < MAX_CANDIDATES; match = pattern.exec(text)) {
        positions.push(positionOf(text, match.index));
    }
    return positions;
};

const collectEdits = (edit: WorkspaceEdit): Map<string, TextEdit[]> => {
    const byFile = new Map<string, TextEdit[]>();
    const add = (uri: string, edits: readonly TextEdit[]): void => {
        const file = fileURLToPath(uri);
        const list = byFile.get(file) ?? [];
        list.push(...edits);
        byFile.set(file, list);
    };
    for (const [uri, edits] of Object.entries(edit.changes ?? {})) {
        add(uri, edits);
    }
    for (const change of edit.documentChanges ?? []) {
        if (change.textDocument !== undefined && change.edits !== undefined) {
            add(change.textDocument.uri, change.edits);
        }
    }
    return byFile;
};

// Resolve positions once against the original text, then assemble the result without copying the file per edit.
const applyToFile = (file: string, edits: readonly TextEdit[]): void => {
    const text = readFileSync(file, "utf8");
    const starts = lineStartsOf(text);
    const offsetOf = (position: Position): number => Math.min((starts[position.line] ?? text.length) + position.character, text.length);
    const ordered = edits
        .map((edit) => ({ start: offsetOf(edit.range.start), end: offsetOf(edit.range.end), newText: edit.newText }))
        .toSorted((a, b) => b.start - a.start);
    const parts: string[] = [];
    let end = text.length;
    for (const edit of ordered) {
        parts.push(text.slice(edit.end, end), edit.newText);
        end = edit.start;
    }
    parts.push(text.slice(0, end));
    writeFileSync(file, parts.toReversed().join(""));
};

// Renames every usage of `symbol` across its project and writes each touched file.
// Throws when nothing by that name can be renamed from `file`.
export const rename = async (file: string, symbol: string, newName: string): Promise<RenameResult> => {
    const text = readFileSync(file, "utf8");
    const uri = pathToFileURL(file).href;
    const rootDir = dirname(findTsconfig(file) ?? file);
    const session = new LspSession(compilerExePath(), ["--lsp", "--stdio"], rootDir);
    try {
        await session.request(
            "initialize",
            {
                processId: process.pid,
                rootUri: pathToFileURL(rootDir).href,
                capabilities: { textDocument: { documentSymbol: { hierarchicalDocumentSymbolSupport: true } } },
            },
            REQUEST_TIMEOUT_MS,
        );
        session.notify("initialized", {});
        session.notify("textDocument/didOpen", {
            textDocument: { uri, languageId: LANGUAGE_IDS[extname(file)] ?? "typescript", version: 1, text },
        });
        const outline = (await session.request("textDocument/documentSymbol", { textDocument: { uri } }, REQUEST_TIMEOUT_MS)) as
            readonly DocumentSymbol[] | null;
        const anchored = outline === null ? undefined : symbolPosition(outline, symbol);
        const candidates = anchored !== undefined ? [anchored] : lexicalCandidates(text, symbol);
        if (candidates.length === 0) {
            throw new Error(`nothing named "${symbol}" in ${file}`);
        }
        let refusal: Error | undefined;
        for (const position of candidates) {
            let edit: WorkspaceEdit | null;
            try {
                edit = (await session.request(
                    "textDocument/rename",
                    { textDocument: { uri }, position, newName },
                    REQUEST_TIMEOUT_MS,
                )) as WorkspaceEdit | null;
            } catch (error) {
                refusal = error instanceof Error ? error : new Error(String(error));
                continue;
            }
            const byFile = edit === null ? new Map<string, TextEdit[]>() : collectEdits(edit);
            if (byFile.size === 0) {
                continue;
            }
            let edits = 0;
            for (const [target, textEdits] of byFile) {
                applyToFile(target, textEdits);
                edits += textEdits.length;
            }
            return { changedFiles: [...byFile.keys()], edits };
        }
        throw refusal ?? new Error(`"${symbol}" cannot be renamed from ${file} (it may be external or ambient)`);
    } finally {
        session.dispose();
    }
};
