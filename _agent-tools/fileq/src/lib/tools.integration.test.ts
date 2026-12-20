import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { onPath } from "./tools.js";

let base: string;
const path = process.env["PATH"];
beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), "fileq-tools-"));
});
afterEach(() => {
    process.env["PATH"] = path;
    rmSync(base, { recursive: true, force: true });
});

test("a program is found in any PATH folder, under the name this platform gives it", () => {
    const bin = join(base, "bin");
    mkdirSync(bin);
    writeFileSync(join(bin, process.platform === "win32" ? "probe.exe" : "probe"), "", { mode: 0o755 });
    process.env["PATH"] = [base, bin].join(delimiter);
    expect(onPath("probe")).toBe(true);
    expect(onPath("absent")).toBe(false);
});
