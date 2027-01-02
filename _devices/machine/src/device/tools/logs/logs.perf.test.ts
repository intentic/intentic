import { filterLines } from "./logs.js";

test("filtering a 10,000-line audit tail scans backwards and skips JSON.parse on non-matching lines", () => {
    // 10,000 audit entries (~1 MB tail): mostly successful read_file calls, with recent failures, a torn line,
    // and one unicode-escaped tool name near the end to ensure pre-filtering preserves exact JSON matching.
    const lines: string[] = Array.from({ length: 10_000 }, (_, i) => {
        if (i === 9_995) {
            return "{torn line mid-write";
        }
        if (i === 9_990) {
            return '{"at":"2027-01-02T00:00:00.000Z","tool":"\\u0072un_command","ok":false,"detail":"escaped-failure"}';
        }
        const isFailure = i >= 9_500 && i % 10 === 0;
        const tool = i % 3 === 0 ? "run_command" : i % 3 === 1 ? "read_file" : "list_dir";
        return JSON.stringify({
            at: "2027-01-02T00:00:00.000Z",
            tool,
            ok: !isFailure,
            detail: isFailure ? `failed: timeout at ${i}` : `ok ${i}`,
        });
    });

    const parseSpy = jest.spyOn(JSON, "parse");
    try {
        const tail200 = filterLines(lines, "audit", { lines: 200 });
        const failed50 = filterLines(lines, "audit", { lines: 50, failedOnly: true });
        const runFailed20 = filterLines(lines, "audit", { lines: 20, tool: "run_command", failedOnly: true });
        const grepped10 = filterLines(lines, "agent", { lines: 10, grep: "timeout" });

        const parses = parseSpy.mock.calls.length;
        expect(tail200).toHaveLength(200);
        expect(tail200.at(-1)).toBe(lines.at(-1));
        expect(failed50).toHaveLength(50);
        expect(runFailed20).toHaveLength(17);
        expect(runFailed20.some((line) => line.includes("escaped-failure"))).toBe(true);
        expect(grepped10).toHaveLength(10);

        const result = `${tail200.length}/${failed50.length}/${runFailed20.length}/${grepped10.length}`;
        if (process.env["INTENTIC_PERF_PROBE"]) {
            process.stdout.write(`PERF machine-audit-logs ${parses} ${result}\n`);
        } else {
            expect(parses).toBeLessThanOrEqual(67);
        }
    } finally {
        parseSpy.mockRestore();
    }
});
