import { appendFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentLogReader, logSize } from "./agent-log.js";

let dir: string;
let path: string;
beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "agent-log-reader-"));
    path = join(dir, "agent.log");
});
afterEach(async () => await rm(dir, { recursive: true, force: true }));

test("skips what was there before and delivers each appended line once, the last without its newline at the end", async () => {
    await writeFile(path, "earlier: 日本語\n");
    const lines: string[] = [];
    const reader = agentLogReader(path, await logSize(path), (line) => lines.push(line));
    expect(await reader.read()).toBe(0);
    await appendFile(path, "one\ntwo\nlast");
    await reader.read();
    expect(await reader.read()).toBe(0);
    expect(lines).toEqual(["one", "two"]);
    reader.end();
    expect(lines).toEqual(["one", "two", "last"]);
});

test("a character split across writes and a line longer than one read arrive whole", async () => {
    const bytes = Buffer.from("日本語\n");
    const lines: string[] = [];
    const reader = agentLogReader(path, 0, (line) => lines.push(line));
    await writeFile(path, bytes.subarray(0, 2));
    await reader.read();
    expect(lines).toEqual([]);
    await appendFile(path, Buffer.concat([bytes.subarray(2), Buffer.from(`${"x".repeat(70_000)}\r\n`)]));
    await reader.read();
    expect(lines).toEqual(["日本語", "x".repeat(70_000)]);
});

test("a log that is not there yet, and one truncated under the reader, are read from their start", async () => {
    const lines: string[] = [];
    const reader = agentLogReader(path, 0, (line) => lines.push(line));
    expect(await reader.read()).toBe(0);
    await writeFile(path, "old incomplete line");
    await reader.read();
    await writeFile(path, "fresh\n");
    await reader.read();
    reader.end();
    expect(lines).toEqual(["fresh"]);
});
