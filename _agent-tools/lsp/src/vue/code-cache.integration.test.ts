import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openCodeCache } from "./code-cache.js";

let root: string;
beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "lsp-code-cache-"));
});
afterEach(() => {
    rmSync(root, { recursive: true, force: true });
});

const code = (text: string) => ({ text, extension: ".ts" });
const packs = (): string[] => {
    const [identity] = readdirSync(join(root, "vue"));
    return readdirSync(join(root, "vue", identity!)).map((name) => join(root, "vue", identity!, name));
};

test("code is found again by the file's name, its content and what generated it, and by nothing less", () => {
    const first = openCodeCache("generator 1", root);
    first.put("/a.vue", "<p/>", code("a"));
    first.close();
    const next = openCodeCache("generator 1", root);
    expect(next.get("/a.vue", "<p/>")).toEqual(code("a"));
    expect(next.get("/b.vue", "<p/>")).toBeUndefined();
    expect(next.get("/a.vue", "<b/>")).toBeUndefined();
    expect(openCodeCache("generator 2", root).get("/a.vue", "<p/>")).toBeUndefined();
});

test("a run that is stopped halfway leaves what it generated so far, in batches", () => {
    const stopped = openCodeCache("g", root);
    for (let i = 0; i < 700; i += 1) {
        stopped.put(`/${String(i)}.vue`, "", code(String(i)));
    }
    const next = openCodeCache("g", root);
    expect(next.get("/599.vue", "")).toEqual(code("599"));
    expect(next.get("/600.vue", "")).toBeUndefined();
});

test("many packs are folded into one that keeps what is in use, and one that cannot be read costs only itself", () => {
    for (let i = 0; i < 16; i += 1) {
        const run = openCodeCache("g", root);
        run.put(`/${String(i)}.vue`, "", code(String(i)));
        run.close();
    }
    expect(packs()).toHaveLength(16);
    const folding = openCodeCache("g", root);
    expect(folding.get("/0.vue", "")).toEqual(code("0"));
    folding.close();
    expect(packs()).toHaveLength(1);
    expect(openCodeCache("g", root).get("/0.vue", "")).toEqual(code("0"));
    writeFileSync(packs()[0]!, "cut short");
    expect(openCodeCache("g", root).get("/0.vue", "")).toBeUndefined();
});
