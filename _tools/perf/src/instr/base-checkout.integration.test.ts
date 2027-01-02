import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { installHarness } from "./base-checkout.js";

test("the base uses today's probe, fixtures and scenarios with the base's production package", () => {
    const dir = mkdtempSync(join(tmpdir(), "harness-"));
    const write = (file: string, value: string): void => {
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, value);
    };
    try {
        const repo = join(dir, "current");
        const perf = join(dir, "base/_tools/perf");
        const compiled = join(repo, "_tools/perf/dist/instr");
        const scope = join(repo, "_tools/perf/node_modules/@intentic");
        mkdirSync(scope, { recursive: true });
        for (const tree of ["current", "base"]) {
            write(join(dir, tree, "_devices/demo/package.json"), tree);
        }
        symlinkSync(join(repo, "_devices/demo"), join(scope, "demo"), "dir");
        write(join(compiled, "scenarios/new.js"), "new");
        write(join(compiled, "fixtures.js"), "current");
        write(join(compiled, "counted-process.js"), "probe");
        write(join(perf, "dist/instr/fixtures.js"), "obsolete");
        expect(installHarness(repo, perf, compiled)).toEqual(["--filter", "@intentic/demo..."]);
        for (const path of ["scenarios/new.js", "fixtures.js", "counted-process.js"]) {
            expect(readFileSync(join(perf, "dist/instr", path), "utf8")).toBe(readFileSync(join(compiled, path), "utf8"));
        }
        expect(realpathSync(join(perf, "node_modules/@intentic/demo"))).toBe(realpathSync(join(dir, "base/_devices/demo")));
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});
