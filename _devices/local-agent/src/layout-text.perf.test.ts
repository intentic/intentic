import { createHash } from "node:crypto";
import { charWidth, clean, displayWidth, liveLine, questionLines, rowLines, settledLine, stopLines, truncate, UNICODE, wrap, type Pen } from "./layout.js";

const digest = (lines: readonly string[]): string => createHash("sha256").update(lines.join("\n")).digest("hex").slice(0, 16);

test("layout text primitives measure, clean, truncate, wrap and paint without per-call RegExp or iterator allocations", () => {
    const pen: Pen = { colour: true, glyphs: UNICODE, width: 72 };
    const longDetail = "layer 3 of 7 downloading sha256:abcdef0123456789\twith\ncontrols ".repeat(32);
    const longAnsi = `\u001b[2m${"正在复制项目文件夹中的所有文件和目录😀 ".repeat(40)}\u001b[0m`;
    const paragraph =
        "The sync transport synchronizes every workspace change between this device and the sandbox while keeping URLs like https://sandbox-40ebeea77f90.intentic.dev/path intact across narrow terminals and CJK labels 同步文件夹到沙箱 ".repeat(
            4,
        );
    const errorMessage =
        "found 2 problems — fix them and run the same command again:\r\n\r\n  1. Docker\r\n     problem: Docker is not running on this device yet.\r\n     fix:     start Docker Desktop and wait until it answers.\r\n  2. Disk space\r\n     problem: 3 GiB free on the system drive.\r\n     fix:     free at least 9 GiB before trying again.\n";

    let ops = 0;
    const OrigRegExp = globalThis.RegExp;
    const replaceSpy = jest.spyOn(String.prototype, "replace");
    const splitSpy = jest.spyOn(String.prototype, "split");
    const iterSpy = jest.spyOn(String.prototype, Symbol.iterator);

    const outputs: string[] = [];
    globalThis.RegExp = new Proxy(OrigRegExp, {
        construct(target, args, newTarget) {
            ops += 1;
            return Reflect.construct(target, args, newTarget);
        },
        apply(target, _thisArg, args: [string | RegExp, string?]) {
            ops += 1;
            return target(args[0], args[1]);
        },
    });

    try {
        let widthSum = 0;
        for (let i = 0; i < 200; i += 1) {
            outputs.push(liveLine(pen, UNICODE.spinner[i % UNICODE.spinner.length]!, (i % 12) + 1, "Pulling image 同步", i % 2 === 0 ? longDetail : longAnsi, "12s · ~3m left"));
            outputs.push(truncate(i % 2 === 0 ? longDetail : longAnsi, 40));
            outputs.push(clean(i % 2 === 0 ? "Pulling the image layer 3 of 7" : "line one\tline two\nline three\u001b[0m"));
            widthSum += displayWidth(i % 2 === 0 ? "\u001b[2mPulling the image\u001b[0m" : "正在复制😀e\u0301");
            widthSum += charWidth(0x4e00 + i) + charWidth(0x0300 + (i % 40)) + charWidth(0x1f600 + (i % 20));
        }
        for (let i = 0; i < 100; i += 1) {
            outputs.push(...wrap(paragraph, 64));
        }
        for (let i = 0; i < 50; i += 1) {
            outputs.push(settledLine(pen, "ok", i + 1, "Download the agent 同步", "4.2s"));
            outputs.push(...rowLines(pen, "warn", "Disk space", "12 GiB free, and the image needs about 9 GiB once unpacked"));
            outputs.push(...questionLines(pen, "Remove sandbox-40ebeea77f90?", "Its agents stop now.\r\nFiles stay recoverable for 7 days.\n"));
            outputs.push(...stopLines(pen, errorMessage));
        }
        const measured = ops + replaceSpy.mock.calls.length + splitSpy.mock.calls.length + iterSpy.mock.calls.length;

        globalThis.RegExp = OrigRegExp;
        replaceSpy.mockRestore();
        splitSpy.mockRestore();
        iterSpy.mockRestore();

        const result = `${outputs.length} ${widthSum} ${digest(outputs)}`;
        if (process.env["INTENTIC_PERF_PROBE"]) {
            process.stdout.write(`PERF local-agent-layout-text ${measured} ${result}\n`);
        } else {
            expect(measured).toBe(0);
        }
    } finally {
        globalThis.RegExp = OrigRegExp;
        replaceSpy.mockRestore();
        splitSpy.mockRestore();
        iterSpy.mockRestore();
    }
});
