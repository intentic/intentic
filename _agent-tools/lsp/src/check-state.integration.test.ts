import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openCheckState } from "./check-state.js";

const SUFFIX = ".bun-check.tsbuildinfo";
let root: string;
beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "lsp-check-state-"));
});
afterEach(() => {
    rmSync(root, { recursive: true, force: true });
});

const fileOf = (state: { readonly args: readonly string[] }): string => `${state.args.at(-1)!}${SUFFIX}`;

test("a run starts from what the last one kept, on a copy of its own", () => {
    const first = openCheckState("/p/tsconfig.json", root);
    expect(existsSync(fileOf(first))).toBe(false);
    writeFileSync(fileOf(first), "one");
    first.keep();
    const [a, b] = [openCheckState("/p/tsconfig.json", root), openCheckState("/p/tsconfig.json", root)];
    expect([readFileSync(fileOf(a), "utf8"), readFileSync(fileOf(b), "utf8")]).toEqual(["one", "one"]);
    expect(fileOf(a)).not.toBe(fileOf(b));
    expect(existsSync(fileOf(openCheckState("/q/tsconfig.json", root)))).toBe(false);
});

test("a run that ends without keeping leaves the last state, and one that crashed drops it", () => {
    const first = openCheckState("/p/tsconfig.json", root);
    writeFileSync(fileOf(first), "one");
    first.keep();
    const second = openCheckState("/p/tsconfig.json", root);
    second.discard();
    expect(readdirSync(join(root, "state"))).toHaveLength(1);
    openCheckState("/p/tsconfig.json", root).distrust();
    expect(readdirSync(join(root, "state"))).toEqual([]);
});

test("what no run has written for two weeks goes, a killed run's copy with it", () => {
    const killed = openCheckState("/gone/tsconfig.json", root);
    writeFileSync(fileOf(killed), "half");
    const long = new Date(Date.now() - 15 * 24 * 60 * 60_000);
    utimesSync(fileOf(killed), long, long);
    openCheckState("/p/tsconfig.json", root);
    expect(readdirSync(join(root, "state"))).toEqual([]);
});
