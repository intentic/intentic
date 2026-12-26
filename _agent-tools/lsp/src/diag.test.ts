import { join } from "node:path";
import type { ProjectReport } from "./client.js";
import { reportLines } from "./diag.js";
import type { Diagnostic } from "./report.js";

const project = { tsconfig: join(process.cwd(), "tsconfig.json"), name: "@fixture/app" };
const error = (file: string, line = 1): Diagnostic => ({ file, line, column: 2, category: "error", code: 2322, message: "broken" });
const report = (over: Partial<Extract<ProjectReport, { ms: number }>>): ProjectReport => ({
    project,
    asked: ["/a.ts"],
    diagnostics: [],
    elsewhere: [],
    notCompiled: [],
    checked: 40,
    syntaxOnly: false,
    ms: 2_400,
    ...over,
});

test("a clean project is one line", () => {
    expect(reportLines(report({}))).toEqual(["lsp: @fixture/app: tsconfig.json, all 40 files checked for 1 file named: no errors (2s)"]);
});

test("errors outside the files named are written out up to a limit and counted past it", () => {
    const lines = reportLines(report({ diagnostics: [error("/a.ts")], elsewhere: Array.from({ length: 34 }, (_, i) => error("/b.ts", i + 1)) }));
    expect(lines[0]).toBe("/a.ts:1:2: error TS2322: broken");
    expect(lines[1]).toBe("lsp: @fixture/app: in files you did not name:");
    expect(lines.filter((line) => line.startsWith("/b.ts"))).toHaveLength(30);
    expect(lines.at(-2)).toBe("lsp: @fixture/app: and 4 more there");
    expect(lines.at(-1)).toEndWith(": 1 error in the files named, 34 in the rest of the project (2s)");
});

test("a check that stopped at syntax says it read no types, and one that did not run is no verdict", () => {
    expect(reportLines(report({ diagnostics: [error("/a.ts")], syntaxOnly: true })).at(-2)).toContain("only syntax was checked");
    expect(reportLines({ project, asked: ["/a.ts"], failure: "no bun" })).toEqual([
        "lsp: @fixture/app: diagnostics unavailable (tsconfig.json): no bun",
    ]);
});
