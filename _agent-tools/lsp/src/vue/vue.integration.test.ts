import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { requires } from "@intentic/testing/requires";
import { diagnoseFiles } from "../diag.js";
import { parseCheckerOutput } from "../report.js";

// A Vue package checked through the mapper and by the package's own vue-tsc, side by side: what the first says is held to
// be what the second says, over components that raise what vue-tsc reports and what it keeps to itself.

// The editor kit's install carries vue, vue-tsc and the TypeScript it runs on; found above this file, not counted.
const kitModules = (): string => {
    for (let dir = import.meta.dirname; ; dir = dirname(dir)) {
        const candidate = join(dir, "_editor", "ui", "node_modules");
        if (existsSync(candidate) || dirname(dir) === dir) {
            return candidate;
        }
    }
};
const KIT_MODULES = kitModules();
const VUE_TSC = join(KIT_MODULES, "vue-tsc", "bin", "vue-tsc.js");
const vueTsc = requires(existsSync(VUE_TSC), `vue-tsc installed under ${KIT_MODULES}`);

const FILES = {
    "package.json": JSON.stringify({
        name: "@fixture/app",
        devDependencies: { "vue-tsc": "*" },
        scripts: { typecheck: "vue-tsc --noEmit -p tsconfig.app.json" },
    }),
    "tsconfig.app.json": JSON.stringify({
        compilerOptions: {
            strict: true,
            module: "ESNext",
            moduleResolution: "bundler",
            target: "ES2022",
            skipLibCheck: true,
            noEmit: true,
            types: [],
        },
        include: ["src/**/*.ts", "src/**/*.vue", "env.d.ts"],
    }),
    "env.d.ts": "declare const APP_NAME: string;\n",
    // The change: a number until now. Counter imports it, Page only through Counter's prop, wrong.ts through nothing.
    "src/count.ts": 'export const count = (): string => "1";\n',
    "src/Counter.vue": [
        '<script setup lang="ts">',
        'import { count } from "./count";',
        "const shown: number = count();",
        "const name: string = APP_NAME;",
        "defineProps<{ from: number; label?: string }>();",
        "defineEmits<{ step: [by: number] }>();",
        "</script>",
        '<template><span :title="name" v-html="name">{{ shown }}{{ nmae }}</span></template>',
        "",
    ].join("\n"),
    "src/Page.vue": [
        '<script setup lang="ts">',
        'import Counter from "./Counter.vue";',
        "const stepped = (by: string): string => by;",
        "</script>",
        "<template>",
        // An unknown directive, attribute and event, which vue-tsc lets pass unless it is told to be strict.
        '  <Counter v-nowhere :from="1" whatever="x" @elsewhere="stepped" />',
        '  <Counter :from="`one`" @step="stepped" />',
        "  <!-- @vue-expect-error a wrong prop on purpose -->",
        '  <Counter :from="true" />',
        "  <!-- @vue-expect-error nothing wrong here -->",
        '  <Counter :from="2" />',
        "  <!-- @vue-ignore -->",
        "  <Counter />",
        "  <Counter />",
        "</template>",
        "",
    ].join("\r\n"),
    "src/plain.vue": '<template><p :class="{ on: gone }">zażółć 𝒳 {{ gone }}</p></template>\n',
    "src/wrong.ts": 'export const wrong: number = "an error of its own";\n',
    "vite.config.ts": "export default {};\n",
};

let root: string;
const cacheHome = process.env["XDG_CACHE_HOME"];
beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "lsp-vue-"));
    process.env["XDG_CACHE_HOME"] = join(root, "home");
    symlinkSync(KIT_MODULES, join(root, "node_modules"), "dir");
    for (const [path, text] of Object.entries(FILES)) {
        mkdirSync(dirname(join(root, path)), { recursive: true });
        writeFileSync(join(root, path), text);
    }
});
afterAll(() => {
    rmSync(root, { recursive: true, force: true });
    if (cacheHome === undefined) {
        delete process.env["XDG_CACHE_HOME"];
    } else {
        process.env["XDG_CACHE_HOME"] = cacheHome;
    }
});

const PLACED = /^(\/.+:\d+:\d+): error (TS\d+)/u;
const diag = async (files: readonly string[]): Promise<{ lines: string[]; refused: boolean; placed: string[] }> => {
    const lines: string[] = [];
    const refused = await diagnoseFiles(
        files.map((file) => join(root, file)),
        { timeoutMs: 60_000 },
        (line) => void lines.push(line),
    );
    return { lines, refused, placed: lines.flatMap((line) => PLACED.exec(line)?.slice(1).join(" ") ?? []).toSorted() };
};

// Without the heavy-command hook, so the fixture's compiler runs in place rather than in the sandbox's queue.
const { NODE_OPTIONS: _hook, INTENTIC_HEAVY: _table, ...quiet } = process.env;

describe.skipIf(!vueTsc.runs)(vueTsc.title("a Vue package"), () => {
    test("is told exactly what its own vue-tsc says, at the same places, on a first run and on one that finds its code in the cache", async () => {
        // Node, never bun: vue-tsc patches TypeScript's compiler as node loads it.
        const run = spawnSync("node", [VUE_TSC, "--noEmit", "--pretty", "false", "-p", "tsconfig.app.json"], {
            cwd: root,
            env: quiet,
            encoding: "utf8",
        });
        const expected = parseCheckerOutput(run.stdout, root)
            .diagnostics.map((d) => `${d.file}:${String(d.line)}:${String(d.column)} TS${String(d.code)}`)
            .toSorted();
        expect(expected.length).toBeGreaterThan(8);
        const first = await diag(["src/count.ts"]);
        expect(first.placed).toEqual(expected);
        expect(readdirSync(join(root, "home", "intentic-lsp", "vue"))).toHaveLength(1);
        expect((await diag(["src/count.ts"])).placed).toEqual(expected);
        // Both runs read the project through one config, in a directory git passes over.
        expect(readdirSync(join(root, ".cache", "lsp")).toSorted()).toEqual([".gitignore", expect.stringMatching(/^[\da-f]{12}$/u)]);
        // One real vue-tsc run and two real checks: 5 s alone, many times that on a machine short of memory.
    }, 120_000);

    test("the answer sets what was asked about apart from the rest, and names what the project does not compile", async () => {
        const { lines, refused } = await diag(["src/wrong.ts", "vite.config.ts", "env.d.ts"]);
        expect(refused).toBe(false);
        expect(lines[0]).toBe(`${join(root, "src/wrong.ts")}:1:14: error TS2322: Type 'string' is not assignable to type 'number'.`);
        expect(lines[1]).toBe("lsp: @fixture/app: in files you did not name:");
        expect(lines.at(-1)).toMatch(/^lsp: compiled by no project above, so not checked: \S+vite\.config\.ts$/u);
        expect(lines.at(-2)).toMatch(
            /^lsp: @fixture\/app: \S+tsconfig\.app\.json, all \d+ files checked for 3 files named: 1 error in the files named, \d+ in the rest of the project \(\d+s\)$/u,
        );
        // One real check of the fixture, a second alone and many times that on a machine short of memory.
    }, 60_000);

    test("two checkouts of the same Vue package share one code cache and placement cache", async () => {
        const clone = mkdtempSync(join(tmpdir(), "lsp-vue-clone-"));
        try {
            symlinkSync(KIT_MODULES, join(clone, "node_modules"), "dir");
            for (const [path, text] of Object.entries(FILES)) {
                mkdirSync(dirname(join(clone, path)), { recursive: true });
                writeFileSync(join(clone, path), text);
            }
            const lines: string[] = [];
            const refused = await diagnoseFiles([join(clone, "src/count.ts")], { timeoutMs: 60_000 }, (line) => void lines.push(line));
            expect(refused).toBe(false);
            // Still a single identity directory in the shared cache (no second cold cache for the second checkout).
            expect(readdirSync(join(root, "home", "intentic-lsp", "vue"))).toHaveLength(1);
            expect(readdirSync(join(root, "home", "intentic-lsp", "vue-place"))).toHaveLength(1);
            // Diagnostics are reported under the clone's own paths, not the first checkout's.
            const placed = lines.flatMap((line) => PLACED.exec(line)?.slice(1).join(" ") ?? []);
            expect(placed.length).toBeGreaterThan(8);
            expect(placed.every((entry) => entry.startsWith(clone))).toBe(true);
        } finally {
            rmSync(clone, { recursive: true, force: true });
        }
        // One real check of the cloned fixture, many times slower on a machine short of memory.
    }, 60_000);
});
