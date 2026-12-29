import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { mkdtemp, readdir, readFile, rm, stat, truncate, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { requires } from "@intentic/testing/requires";
import { SETTLES, waitFor } from "@intentic/testing/bun";
import { createPaneRenderer } from "../../src/logs/pane-log-clean.js";
import { compile, compiler } from "./compile.js";

// The program tmux pipes a pane into: what it does with the log file, the clock and the pane's process. What it makes of
// the bytes is vt-screen.integration.test.ts's.

const cc = compiler();
const native = requires(cc !== undefined, "a C compiler", { absentOnCi: "the image builds the native helpers with its own compiler" });

let root = "";
let program = "";
const running: ChildProcessWithoutNullStreams[] = [];
beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "pane-log-native-"));
    if (cc !== undefined) {
        program = join(root, "pane-log-clean");
        compile(cc, "pane-log-clean.c", program);
    }
});
afterAll(async () => {
    for (const child of running) {
        child.kill("SIGKILL");
    }
    await rm(root, { recursive: true, force: true });
});

const start = (command: string, args: readonly string[]): ChildProcessWithoutNullStreams => {
    const child = spawn(command, args);
    child.stdin.on("error", () => {});
    running.push(child);
    return child;
};
const ended = (child: ChildProcessWithoutNullStreams): Promise<number | null> => new Promise((settle) => child.on("close", settle));
const holds = (file: string, text: string) => waitFor(async () => expect(await readFile(file, "utf8").catch(() => "")).toBe(text), SETTLES);

describe.skipIf(!native.runs)(native.title("the native pane log"), () => {
    it("writes what the pane shows once it is quiet, and only the lines that changed after that", async () => {
        const file = join(root, "tail.log");
        const log = start(program, [file, "80", "24"]);
        log.stdin.write("\x1b[32mone\x1b[0m\r\n10%\r55%");
        await holds(file, "one\n55%\n");
        // Enough to scroll lines into the history, which is what no longer changes and stays where it is.
        const lines = Array.from({ length: 100 }, (_, at) => `line ${String(at)}`);
        log.stdin.write(`\r\n${lines.join("\r\n")}\r\n`);
        const before = `one\n55%\n${lines.join("\n")}\n`;
        await holds(file, before);
        const { ino } = await stat(file);
        log.stdin.write("more\r\n");
        await holds(file, `${before}more\n`);
        expect((await stat(file)).ino).toBe(ino);

        // Cut or removed by the logs prune: whole again with the next output.
        await truncate(file, 10);
        log.stdin.write("after the cut\r\n");
        await holds(file, `${before}more\nafter the cut\n`);
        await unlink(file);
        log.stdin.end("after the removal\r\n");
        expect(await ended(log)).toBe(0);
        expect(await readFile(file, "utf8")).toBe(`${before}more\nafter the cut\nafter the removal\n`);
        expect((await readdir(root)).filter((name) => name.includes(".tmp"))).toEqual([]);
    });

    it("ends with the pane's process, though the pipe stays open", async () => {
        const file = join(root, "ended.log");
        const pane = start("/bin/sleep", ["300"]);
        const log = start(program, [file, "80", "24", String(pane.pid)]);
        const over = ended(log);
        log.stdin.write("last words");
        await holds(file, "last words\n");
        expect(log.exitCode).toBeNull();
        pane.kill("SIGKILL");
        expect(await over).toBe(0);
    });

    it("writes the same file as the renderer it stands in for, across a screen's worth of redraws and a deep history", async () => {
        const file = join(root, "same.log");
        const output = Buffer.from(
            Array.from({ length: 12_000 }, (_, at) => `\x1b[3${String(at % 8)}m${String(at)}\x1b[0m żółć 日本 ${"x".repeat(at % 200)}\r\n${at % 50 === 0 ? "\x1b[3A\x1b[2Kredrawn\x1b[3B\r" : ""}`).join(""),
        );
        const renderer = createPaneRenderer({ cols: 200, rows: 50, scrollback: 10_000 });
        await renderer.write(output);
        const log = start(program, [file, "not a width", ""]);
        const over = ended(log);
        log.stdin.end(output);
        expect(await over).toBe(0);
        expect(await readFile(file, "utf8")).toBe(renderer.render());
    });

    it("says what is wrong when it cannot write", async () => {
        const nameless = start(program, []);
        const said: Buffer[] = [];
        nameless.stderr.on("data", (chunk: Buffer) => said.push(chunk));
        expect(await ended(nameless)).toBe(1);
        expect(Buffer.concat(said).toString()).toBe("pane-log-clean: missing output file argument\n");
        const lost = start(program, [join(program, "is no directory", "x.log")]);
        const over = ended(lost);
        lost.stdin.end("text");
        expect(await over).toBe(1);
    });
});
