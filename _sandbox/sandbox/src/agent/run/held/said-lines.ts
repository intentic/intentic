// The lines an agent's CLI and the SDK say to each other, one JSON message each (the SDK's stream-json protocol), read only
// as far as holding an agent needs: which kind a line is, and where in the agent's output it ends.

/** The field an output line carries to the end of the pipeline: the byte its line ends at (held-run.ts reads it back). */
const AT = "at";

const NEWLINE = 0x0a;
const BRACE = 0x7d;

/** Cuts bytes into whole lines, each with the offset just past it; what is unfinished waits for the rest. */
export class LineCutter {
    private pieces: Buffer[] = [];

    constructor(private position = 0) {}

    /** Bytes taken so far, the unfinished line's included. */
    get taken(): number {
        return this.position + this.pieces.reduce((sum, piece) => sum + piece.length, 0);
    }

    *take(bytes: Buffer): Generator<{ readonly line: Buffer; readonly end: number }> {
        let from = 0;
        for (let at = bytes.indexOf(NEWLINE); at !== -1; at = bytes.indexOf(NEWLINE, from)) {
            const rest = bytes.subarray(from, at);
            const line = this.pieces.length === 0 ? rest : Buffer.concat([...this.pieces, rest]);
            this.pieces = [];
            this.position += line.length + 1;
            from = at + 1;
            yield { line, end: this.position };
        }
        if (from < bytes.length) {
            this.pieces.push(bytes.subarray(from));
        }
    }
}

/** The line with where it ends written into it, which the SDK hands on with the message it reads it as. */
export const stamped = (line: Buffer, end: number): Buffer =>
    line.length > 2 && line.at(-1) === BRACE
        ? Buffer.concat([line.subarray(0, -1), Buffer.from(`,"${AT}":${String(end)}}\n`, "latin1")])
        : Buffer.concat([line, Buffer.from("\n", "latin1")]);

/** The offset a message of the stream carries, or undefined for one that did not come from a held agent. */
export const endOf = (message: object): number | undefined => {
    const at = (message as { readonly [AT]?: unknown })[AT];
    return typeof at === "number" ? at : undefined;
};

export interface SaidLine {
    readonly type?: unknown;
    readonly subtype?: unknown;
    // Meant for the SDK alone, which hands it to nobody.
    readonly sdk_host_only?: unknown;
    readonly request_id?: unknown;
    readonly request?: { readonly subtype?: unknown; readonly [field: string]: unknown };
    readonly response?: { readonly request_id?: unknown; readonly [field: string]: unknown };
}

/** The message a line holds; undefined for one that does not parse. */
export const messageIn = (line: Buffer | string): SaidLine | undefined => {
    try {
        const value: unknown = JSON.parse(line.toString("utf8"));
        return typeof value === "object" && value !== null ? value : undefined;
    } catch {
        return undefined;
    }
};

// A message names its type before anything nested in it, so the first `"type"` of a line is its own.
const TYPE = /"type":"([a-z_]+)"/u;
const TYPE_WITHIN = 512;

/** A line's message type without parsing it, for lines that run to megabytes (a picture in a tool's answer). */
export const typeOf = (line: Buffer | string): string | undefined =>
    TYPE.exec(typeof line === "string" ? line.slice(0, TYPE_WITHIN) : line.toString("latin1", 0, TYPE_WITHIN))?.[1];

/** The messages of an output whose lines hold `marker`, without reading the rest of it. */
export function* messagesWith(output: Buffer, marker: string): Generator<object> {
    for (let at = output.indexOf(marker); at !== -1; ) {
        const end = output.indexOf(NEWLINE, at);
        const message = messageIn(output.subarray(output.lastIndexOf(NEWLINE, at) + 1, end === -1 ? undefined : end));
        if (message !== undefined) {
            yield message;
        }
        at = end === -1 ? -1 : output.indexOf(marker, end);
    }
}
