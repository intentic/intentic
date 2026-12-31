import { createReadStream } from "node:fs";
import { strToU8, Unzip, UnzipInflate, zipSync } from "fflate";
import { attributeOf } from "../xml.js";

/* A workbook cut down to the rows xlsx.ts can show, for read-excel-file to read in place of the whole one.

   That reader inflates every XML part, decodes each into one string and parses every row of every sheet before it
   returns any, so a 300,000-row export (12 MB) took 707 MB to show 200 rows. Here the zip is read from disk a piece at
   a time and only the parts the reader reads are inflated, each as a stream: a sheet keeps its rows up to the last one
   the derive can show and only counts the rest, and the shared strings keep the entries those rows use. The reader
   then reads a small workbook exactly as it would have read the start of the real one, so what a cell reads as stays
   its decision. */

/** What a sheet held past its kept rows: the rows with a value, and the last column any of them fills. */
export interface SheetTail {
    readonly rows: number;
    readonly width: number;
}

export interface TrimmedWorkbook {
    /** An xlsx of the parts the reader reads, each sheet cut after its kept rows. */
    readonly bytes: Uint8Array;
    /** What each sheet dropped, by sheet name. */
    readonly tails: ReadonlyMap<string, SheetTail>;
}

// Where the reader looks for the workbook and its relationships, which name every other part it reads.
const WORKBOOK = "xl/workbook.xml";
const WORKBOOK_RELS = "xl/_rels/workbook.xml.rels";

// Any namespace prefix on an element, which the reader strips: `<x:row>` is a row to it.
const NS = String.raw`(?:[\w.-]+:)?`;
// A part's root element, past the declaration and any comment, by the name its closing tag must repeat.
const ROOT = /<(?![?!])((?:[\w.-]+:)?[\w.-]+)[\s/>]/;
const SHEET_DATA = new RegExp(`<${NS}sheetData\\b[^>]*?(/?)>`);
const SHEET_DATA_END = new RegExp(`</${NS}sheetData>`);
const ROW = new RegExp(`<${NS}row\\b[^>]*?(?:/>|>[\\s\\S]*?</${NS}row>)`, "g");
const CELL = new RegExp(`<${NS}c\\b([^>]*?)(?:/>|>([\\s\\S]*?)</${NS}c>)`, "g");
// A cell's reference letters and its type, read with patterns made once: every cell of every row is read.
const CELL_COLUMN = /(?:^|\s)r\s*=\s*["']\$?([A-Za-z]+)/;
const CELL_TYPE = /(?:^|\s)t\s*=\s*["']([^"']*)["']/;
const VALUE = new RegExp(`<${NS}v\\b[^>]*>([^<]*)</${NS}v>`);
const INLINE = new RegExp(`<${NS}is\\b[^>]*>([\\s\\S]*?)</${NS}is>`);
const SHARED_STRING = new RegExp(`<${NS}si\\b[^>]*?(?:/>|>[\\s\\S]*?</${NS}si>)`, "g");
const SHEET = new RegExp(`<${NS}sheet\\b([^>]*)>`, "g");
const RELATIONSHIP = new RegExp(`<${NS}Relationship\\b([^>]*)>`, "g");
// `r:id` on a workbook's <sheet>, under whatever prefix the writer bound the relationships namespace to.
const RELATIONSHIP_ID = /(?:^|\s)[\w.-]+:id\s*=\s*(?:"([^"]*)"|'([^']*)')/;

interface Sink {
    readonly push: (text: string) => void;
    /** True once the sink has everything it wants and remaining bytes of this part need not be inflated. */
    readonly isDone?: () => boolean;
    /** The part as the reader should get it. */
    readonly end: () => string;
}

const whole = (): Sink => {
    const pieces: string[] = [];
    return { push: (text) => pieces.push(text), end: () => pieces.join("") };
};

const columnOf = (letters: string): number => [...letters.toUpperCase()].reduce((column, letter) => column * 26 + letter.charCodeAt(0) - 64, 0);

interface RowFacts {
    /** A cell holds a value the reader keeps: not an error, and saved text or a number that is not blank. */
    readonly filled: boolean;
    /** The last column holding a value. */
    readonly width: number;
    /** The highest shared-string index the row reads, -1 for none. */
    readonly shared: number;
}

// What a row holds, read off its XML. The one value counted here that the reader may still read as empty is a shared
// string that is blank, which no spreadsheet program saves.
const rowFacts = (row: string): RowFacts => {
    let width = 0;
    let shared = -1;
    let column = 0;
    for (const [, attributes = "", inner = ""] of row.matchAll(CELL)) {
        const letters = CELL_COLUMN.exec(attributes)?.[1];
        column = letters === undefined ? column + 1 : columnOf(letters);
        const type = CELL_TYPE.exec(attributes)?.[1] ?? "n";
        const value = VALUE.exec(inner)?.[1] ?? INLINE.exec(inner)?.[1]?.replaceAll(/<[^>]*>/g, "");
        if (type === "e" || value === undefined || value.trim() === "") {
            continue;
        }
        width = column;
        if (type === "s") {
            shared = Math.max(shared, Number(value));
        }
    }
    return { filled: width > 0, width, shared };
};

interface SheetCut {
    readonly sink: Sink;
    readonly tail: () => SheetTail;
    /** The highest shared-string index the kept rows read, -1 for none. */
    readonly shared: () => number;
}

// A worksheet up to its `keep`th row with a value, then its </sheetData> and its root's close: what follows the rows
// (merged ranges, hyperlinks, print setup) is nothing the reader reads. The rows past the cut are counted, not kept.
const cutSheet = (keep: number): SheetCut => {
    const out: string[] = [];
    let pending = "";
    let phase: "head" | "rows" | "done" = "head";
    let root = "";
    let kept = 0;
    let shared = -1;
    let tail = { rows: 0, width: 0 };
    // Everything up to <sheetData>, kept whole; the rows come next unless it is <sheetData/>.
    const head = (): void => {
        const open = SHEET_DATA.exec(pending);
        if (open === null) {
            return;
        }
        const end = open.index + open[0].length;
        root = ROOT.exec(pending)?.[1] ?? "";
        out.push(pending.slice(0, end));
        pending = open[1] === "/" ? "" : pending.slice(end);
        phase = open[1] === "/" ? "done" : "rows";
    };
    // Each whole row: kept up to the cut, counted after it, until </sheetData>.
    const rows = (): void => {
        let consumed = 0;
        for (const match of pending.matchAll(ROW)) {
            const end = match.index + match[0].length;
            const facts = rowFacts(match[0]);
            if (kept < keep) {
                out.push(pending.slice(consumed, end));
                kept += facts.filled ? 1 : 0;
                shared = Math.max(shared, facts.shared);
            } else if (facts.filled) {
                tail = { rows: tail.rows + 1, width: Math.max(tail.width, facts.width) };
            }
            consumed = end;
        }
        pending = pending.slice(consumed);
        const close = SHEET_DATA_END.exec(pending);
        if (close !== null) {
            out.push(close[0]);
            pending = "";
            phase = "done";
        }
    };
    const push = (text: string): void => {
        if (phase === "done") {
            return;
        }
        pending += text;
        if (phase === "head") {
            head();
        }
        if (phase === "rows") {
            rows();
        }
    };
    // A sheet that never closes its rows is broken: the reader gets what came, and says so in its own words.
    const end = (): string => (phase === "done" ? `${out.join("")}</${root}>` : out.join("") + pending);
    return { sink: { push, end }, tail: () => tail, shared: () => shared };
};

// The shared strings up to index `last`, closed under their root: the entries no kept cell reads are never parsed.
// Spreadsheet programs number them in the order cells first use them, so the cut usually lands near the top.
const cutSharedStrings = (last: number): Sink => {
    const out: string[] = [];
    let pending = "";
    let count = 0;
    let done = false;
    const push = (text: string): void => {
        if (done) {
            return;
        }
        pending += text;
        let consumed = 0;
        for (const match of pending.matchAll(SHARED_STRING)) {
            if (count > last) {
                out.push(pending.slice(0, match.index));
                done = true;
                return;
            }
            count += 1;
            consumed = match.index + match[0].length;
        }
        out.push(pending.slice(0, consumed));
        pending = pending.slice(consumed);
    };
    // Fewer entries than the kept cells read is a broken file: the reader gets all of it, and says so.
    const end = (): string => {
        const head = out.join("");
        return done ? `${head}</${ROOT.exec(head)?.[1] ?? ""}>` : head + pending;
    };
    return { push, isDone: () => done, end };
};

// Reads the zip at `path` from disk a piece at a time, giving the text of each part `open` returns a sink for to that
// sink as it inflates; the other parts are skipped without inflating. Stops streaming early once `expectCount` wanted
// parts have finished, so a 15 MB sharedStrings.xml or trailing sheets are never read/inflated past the cut.
const readParts = async (path: string, open: (part: string) => Sink | undefined, expectCount?: number): Promise<Map<string, string>> => {
    const parts = new Map<string, string>();
    let stopEarly = false;
    const unzip = new Unzip((file) => {
        if (stopEarly) {
            return;
        }
        const sink = open(file.name);
        if (sink === undefined) {
            return;
        }
        const decoder = new TextDecoder();
        let finished = false;
        const finish = (): void => {
            if (finished) {
                return;
            }
            finished = true;
            parts.set(file.name, sink.end());
            if (expectCount !== undefined && parts.size >= expectCount) {
                stopEarly = true;
            }
        };
        file.ondata = (error, chunk, final) => {
            if (finished) {
                return;
            }
            if (error !== null) {
                throw error;
            }
            sink.push(decoder.decode(chunk, { stream: !final }));
            if (final || sink.isDone?.() === true) {
                finish();
            }
        };
        file.start();
    });
    unzip.register(UnzipInflate);
    const stream = createReadStream(path, { highWaterMark: 64 * 1024 });
    try {
        for await (const chunk of stream) {
            unzip.push(chunk);
            if (stopEarly) {
                stream.destroy();
                break;
            }
        }
        if (!stopEarly) {
            unzip.push(new Uint8Array(0), true);
        }
    } finally {
        stream.destroy();
    }
    return parts;
};

interface WorkbookParts {
    /** Each sheet's part, by relationship id. */
    readonly sheets: ReadonlyMap<string, string>;
    readonly sharedStrings: string;
    readonly styles: string;
}

// The parts the workbook's relationships name, each target resolved as the reader resolves one: from the package root
// when absolute, under xl/ otherwise; the shared strings and styles where the reader looks when none are named.
const partsOf = (rels: string): WorkbookParts => {
    const sheets = new Map<string, string>();
    let sharedStrings = "xl/sharedStrings.xml";
    let styles = "xl/styles.xml";
    for (const [, attributes = ""] of rels.matchAll(RELATIONSHIP)) {
        const id = attributeOf(attributes, "Id") ?? "";
        const target = attributeOf(attributes, "Target") ?? "";
        const part = target.startsWith("/") ? target.slice(1) : `xl/${target}`;
        const kind = (attributeOf(attributes, "Type") ?? "").split("/").at(-1);
        if (kind === "worksheet") {
            sheets.set(id, part);
        } else if (kind === "sharedStrings") {
            sharedStrings = part;
        } else if (kind === "styles") {
            styles = part;
        }
    }
    return { sheets, sharedStrings, styles };
};

// The sheet name the reader reports for each sheet part: the workbook's <sheet>s, through their relationship ids.
const sheetNamesByPart = (workbook: string, sheets: ReadonlyMap<string, string>): Map<string, string> => {
    const names = new Map<string, string>();
    for (const [, attributes = ""] of workbook.matchAll(SHEET)) {
        const name = attributeOf(attributes, "name");
        const id = RELATIONSHIP_ID.exec(attributes);
        const part = sheets.get(id?.[1] ?? id?.[2] ?? "");
        if (name !== undefined && part !== undefined) {
            names.set(part, name);
        }
    }
    return names;
};

/**
 * The workbook at `path` with each sheet cut after its `keep`th row with a value. Undefined when it has no workbook
 * relationships, so the reader can say what the file is instead.
 */
export const trimWorkbook = async (path: string, keep: number): Promise<TrimmedWorkbook | undefined> => {
    const rels = (await readParts(path, (part) => (part === WORKBOOK_RELS ? whole() : undefined), 1)).get(WORKBOOK_RELS);
    if (rels === undefined) {
        return undefined;
    }
    const named = partsOf(rels);
    const sheetParts = new Set(named.sheets.values());
    const cuts = new Map<string, SheetCut>();
    const parts = await readParts(path, (part) => {
        if (sheetParts.has(part)) {
            const cut = cutSheet(keep);
            cuts.set(part, cut);
            return cut.sink;
        }
        return part === WORKBOOK || part === named.styles ? whole() : undefined;
    });
    parts.set(WORKBOOK_RELS, rels);
    // Read shared strings only when kept cells actually reference one, and stop streaming once past `last`.
    const last = Math.max(-1, ...[...cuts.values()].map((cut) => cut.shared()));
    if (last >= 0) {
        const strings = await readParts(path, (part) => (part === named.sharedStrings ? cutSharedStrings(last) : undefined), 1);
        for (const [part, text] of strings) {
            parts.set(part, text);
        }
    }
    const names = sheetNamesByPart(parts.get(WORKBOOK) ?? "", named.sheets);
    const tails = new Map<string, SheetTail>();
    for (const [part, cut] of cuts) {
        const name = names.get(part);
        if (name !== undefined) {
            tails.set(name, cut.tail());
        }
    }
    // Stored, not deflated: the reader inflates it again at once, and it is small.
    const bytes = zipSync(Object.fromEntries([...parts].map(([part, text]) => [part, strToU8(text)])), { level: 0 });
    return { bytes, tails };
};
