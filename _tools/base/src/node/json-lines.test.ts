import { Readable } from "node:stream";
import { runInNewContext } from "node:vm";
import { jsonLines, jsonLinesOf, parsedJsonLines } from "./json-lines.js";

const collect = async (lines: AsyncIterable<unknown>): Promise<unknown[]> => await Array.fromAsync(lines);

async function* chunks(...parts: readonly (Uint8Array | string)[]): AsyncGenerator<Uint8Array | string> {
    yield* parts;
}

// U+2028 and U+2029 are line ends to some splitters and legal inside a JSON string.
test("records survive a cut at every byte: multibyte characters, CRLF, blank lines, a last record with no LF", async () => {
    const records = ['{"text":"zł😀\u2028\u2029"}', ' {"b":2} ', '{"c":3}'];
    const bytes = new TextEncoder().encode(`${records[0]}\r\n \t\r\n${records[1]}\n${records[2]}`);

    for (let at = 0; at <= bytes.length; at++) {
        const parts = chunks(bytes.subarray(0, at), new Uint8Array(), bytes.subarray(at, at + 1), bytes.subarray(at + 1));
        expect(await collect(jsonLinesOf(parts))).toEqual(records);
    }
    expect(await collect(jsonLines(Readable.from([Buffer.from(bytes)])))).toEqual(records);
});

test("bytes from another realm decode even though they fail instanceof Uint8Array", async () => {
    // DOM consumers replace the global typed-array constructors; Node's response buffers keep their own realm.
    const foreignBytes: (bytes: number[]) => Uint8Array = runInNewContext("(bytes) => new Uint8Array(bytes)");
    const foreign = foreignBytes([...new TextEncoder().encode('{"text":"é"}')]);
    expect(foreign instanceof Uint8Array).toBe(false);
    expect(await collect(jsonLinesOf(chunks(foreign)))).toEqual(['{"text":"é"}']);
});

test("text and byte chunks mix, incomplete UTF-8 at the end is flushed, and a blank tail is no record", async () => {
    expect(await collect(jsonLinesOf(chunks('{"a":1}\npre', "fix", new Uint8Array([0xf0]), new Uint8Array([0x9f]))))).toEqual(['{"a":1}', "prefix\ufffd"]);
    expect(await collect(jsonLinesOf(chunks("", "\r", " ", new Uint8Array([0x09]))))).toEqual([]);
});

// One unguarded JSON.parse used to end the whole stream at the first chatty line.
test("parsedJsonLines skips a line that is not JSON, reports it, and goes on", async () => {
    const bad: string[] = [];
    expect(await collect(parsedJsonLines(chunks('{"a":1}\nnot json\n{"b":2}\n'), (line) => bad.push(line)))).toEqual([{ a: 1 }, { b: 2 }]);
    expect(bad).toEqual(["not json"]);
});
