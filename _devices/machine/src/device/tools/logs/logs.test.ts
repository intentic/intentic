import { filterLines } from "./logs.js";

test("a read answers the last lines that pass the grep, and an audit read can keep one tool's failures only", () => {
    const lines = ["keeper sandbox-1: healthy", "watchdog: the agent was paused for 43 s", "keeper sandbox-1: Restarting the sandbox"];
    expect(filterLines(lines, "agent", { lines: 1, grep: "KEEPER" })).toEqual(lines.slice(2));
    expect(filterLines(lines, "agent", { lines: 10 })).toEqual(lines);
    expect(() => filterLines(lines, "agent", { lines: 1, grep: "(" })).toThrow("grep is not a usable pattern");
    const audit = [
        JSON.stringify({ tool: "run_command", ok: true, detail: "{}" }),
        JSON.stringify({ tool: "read_file", ok: false, detail: "refused: outside" }),
        JSON.stringify({ tool: "run_command", ok: false, detail: "failed: boom" }),
        "{torn",
    ];
    expect(filterLines(audit, "audit", { lines: 10, failedOnly: true })).toEqual(audit.slice(1, 3));
    expect(filterLines(audit, "audit", { lines: 10, tool: "run_command", failedOnly: true })).toEqual(audit.slice(2, 3));
    // Unfiltered, the audit is read as it is, torn line and all.
    expect(filterLines(audit, "audit", { lines: 10 })).toHaveLength(4);
});
