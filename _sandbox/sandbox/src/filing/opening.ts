import { mkdtemp, open, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultExec, type ExecFn, withFileqSlot } from "../derived/fileq.js";
import { extOf, familyOf } from "./file-kinds.js";

// HOW A FILE BEGINS, a line or two, for the model that judges where it goes: `document(3).pdf` says nothing of itself and its
// first words say everything. Read by the tools that read documents here anyway, in a child with a limit, and never kept.

const OPENING_CHARS = 400;
const READ_BYTES = 8 * 1024;
const TIMEOUT_MS = 5_000;
// A document past this takes longer to open than its first page is worth.
const MAX_BYTES = 40 * 1024 * 1024;

const PLAIN: ReadonlySet<string> = new Set(["txt", "md", "csv", "tsv", "json", "xml", "eml", "ics", "vcf", "html", "htm", "log", "srt", "gpx", "kml"]);
const BY_FILEQ: ReadonlySet<string> = new Set(["docx", "xlsx", "pptx", "odt", "ods", "odp", "epub", "rtf"]);

const tidy = (text: string): string | undefined => {
    const line = text
        .replace(/<[^>]*>/gu, " ")
        .replace(/[\p{C}\s]+/gu, " ")
        .trim()
        .slice(0, OPENING_CHARS);
    return line.length < 3 ? undefined : line;
};

const firstBytes = async (file: string): Promise<string> => {
    const handle = await open(file, "r");
    try {
        const { buffer, bytesRead } = await handle.read(Buffer.alloc(READ_BYTES), 0, READ_BYTES, 0);
        return buffer.subarray(0, bytesRead).toString("utf8");
    } finally {
        await handle.close();
    }
};

const limits = (signal: AbortSignal | undefined) => ({ timeout: TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024, ...(signal === undefined ? {} : { signal }) });

// fileq goes by the name, and one still landing has none yet: it is shown the file under a name of its own.
const byFileq = async (file: string, ext: string, exec: ExecFn, signal: AbortSignal | undefined): Promise<string> => {
    const folder = await mkdtemp(join(tmpdir(), "opening-"));
    try {
        const named = join(folder, `file.${ext}`);
        await symlink(file, named);
        return (await withFileqSlot(() => exec("fileq", ["read", "--plain", named], { ...limits(signal), cwd: folder }))).stdout;
    } finally {
        await rm(folder, { recursive: true, force: true });
    }
};

const read = async (file: string, ext: string, exec: ExecFn, signal: AbortSignal | undefined): Promise<string> => {
    if (PLAIN.has(ext)) {
        return firstBytes(file);
    }
    if (ext === "pdf") {
        return (await exec("pdftotext", ["-q", "-l", "2", file, "-"], limits(signal))).stdout;
    }
    return BY_FILEQ.has(ext) ? byFileq(file, ext, exec, signal) : "";
};

/** The first words of a document, on one line; undefined for a file that has none, or that did not open in time. */
export const openingOf = async (
    { file, name, size }: { readonly file: string; readonly name: string; readonly size: number },
    options: { readonly exec?: ExecFn; readonly signal?: AbortSignal } = {},
): Promise<string | undefined> => {
    const ext = extOf(name);
    if (size > MAX_BYTES || (familyOf(ext) === undefined && !PLAIN.has(ext))) {
        return undefined;
    }
    // a file no tool can read is judged by its name.
    const text = await read(file, ext, options.exec ?? defaultExec, options.signal).catch(() => "");
    return tidy(text);
};
