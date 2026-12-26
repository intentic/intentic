import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type CheckPlacement, diagnose } from "./client.js";

let dir: string;
beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "lsp-client-"));
});
afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
});

test("a file with no tsconfig above it has no answer at all", async () => {
    writeFileSync(join(dir, "plain.ts"), "export {};\n");
    expect(await diagnose({ files: [join(dir, "plain.ts")] })).toBeUndefined();
});

test("files from several projects are grouped, checked apart, and answered together, one project's refusal beside another's verdict", async () => {
    const files = Object.entries({ one: '{"compilerOptions":{"strict":true,"noEmit":true}}', two: '{"extends":"./missing.json"}' }).map(
        ([name, tsconfig]) => {
            mkdirSync(join(dir, name));
            writeFileSync(join(dir, name, "tsconfig.json"), tsconfig);
            writeFileSync(join(dir, name, "a.ts"), 'export const n: number = "nope";\n');
            return join(dir, name, "a.ts");
        },
    );
    expect(await diagnose({ files })).toMatchObject({ diagnostics: [{ file: files[0], code: 2322 }], unavailable: [{ file: files[1] }] });
});

// Agents edit in bursts: six PostToolUse hooks inside a second, all about one package.
test("a burst of asks about one project shares one trailing run, each answered for its own file, and a run that fails to start blocks no later one", async () => {
    writeFileSync(join(dir, "tsconfig.json"), "{}");
    const files = ["a", "b", "c", "d"].map((name) => join(dir, `${name}.ts`));
    let runs = 0;
    const placement: CheckPlacement = {
        enter: () => {
            runs += 1;
            if (runs === 1) {
                throw new Error("the turn's namespace is gone");
            }
            // What the checker prints: its errors, then every file it read.
            return { command: "/bin/sh", args: ["-c", `echo '${files[2]}(1,1): error TS2322: broken'; printf '%s\\n' ${files.join(" ")}; exit 1`] };
        },
    };
    const [first, ...pooled] = await Promise.allSettled(files.map((file) => diagnose({ files: [file], placement })));
    expect(first).toMatchObject({ status: "rejected", reason: { message: "the turn's namespace is gone" } });
    expect(pooled).toMatchObject([
        { value: { diagnostics: [], elsewhere: [{ file: files[2] }], unavailable: [] } },
        { value: { diagnostics: [{ file: files[2] }], elsewhere: [], unavailable: [] } },
        { value: { diagnostics: [], elsewhere: [{ file: files[2] }], unavailable: [] } },
    ]);
    expect(runs).toBe(2);
    expect(await diagnose({ files: [files[2]!], placement })).toMatchObject({ diagnostics: [{ file: files[2] }] });
});
