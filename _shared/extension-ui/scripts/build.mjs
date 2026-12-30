import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { rolldown } from "rolldown";
import { byName, root as ROOT } from "../../../_tools/checks/lib/repo.mjs";
import { extensionUiNames } from "../names.mjs";

// Builds the published @intentic/extension-ui: dist/index.js, a host-bridge shim re-exporting the shell's own component
// instances, and dist/types/, declarations pruned to what the kit re-exports. Wired to prepack as well as build, since
// dist/ is gitignored and packing without a fresh build would silently ship an empty tarball.

const HERE = import.meta.dirname;
const PKG = resolve(HERE, "..");
// Finds other workspace packages by name rather than by relative path, so a package moving to a new directory can't
// silently break the resolution.
const dirOf = (name) => {
    const found = byName.get(name);
    if (found === undefined) {
        throw new Error(`${name} is not a workspace package, and @intentic/extension-ui is built from its sources.`);
    }
    return found.dir;
};
const UI = dirOf("@intentic/ui");
const TSCONFIG = dirOf("@intentic/tsconfig");
// A folder of this run's own. Several builds of one checkout do overlap: a land rebuilds stale packages in the
// background (dist-rebuild.mjs) while somebody builds the app, and in a shared folder one run deletes what the other is
// reading. Under node_modules, which git and turbo's outputs both leave out and TypeScript still resolves from.
mkdirSync(join(PKG, "node_modules/.cache"), { recursive: true });
const STAGING = mkdtempSync(join(PKG, "node_modules/.cache/extension-ui-"));
process.on("exit", () => rmSync(STAGING, { recursive: true, force: true }));
// What this run makes, moved over the published dist/ only once it is complete.
const DIST = join(STAGING, "dist");
const PUBLISHED = join(PKG, "dist");

const log = (message) => process.stdout.write(`${message}\n`);

// ── 1. Declarations for the kit AND the design system it re-exports ──
// Emitted together with the repository as rootDir, since the two packages live in different workspace directories; step
// 3 narrows the result to what's reachable.
const tsconfig = join(STAGING, "tsconfig.json");
mkdirSync(DIST);
writeFileSync(
    tsconfig,
    JSON.stringify({
        extends: join(TSCONFIG, "tsconfig.vue.json"),
        compilerOptions: {
            noEmit: false,
            declaration: true,
            emitDeclarationOnly: true,
            skipLibCheck: true,
            outDir: join(STAGING, "out"),
            rootDir: ROOT,
            tsBuildInfoFile: join(STAGING, "tsbuildinfo"),
        },
        // In forward slashes: TypeScript matches no file against a glob spelled with backslashes, as join() spells it on
        // Windows, and emitted nothing there without a word.
        include: [join(PKG, "src/**/*.ts"), join(UI, "src/**/*.ts"), join(UI, "src/**/*.vue")].map((glob) => glob.replaceAll("\\", "/")),
    }),
);
log(`emitting declarations…`);
// vue-tsc's own script under node, not node_modules/.bin's entry: that is a shell script on Windows, which cannot start it.
execFileSync(process.execPath, [join(PKG, "node_modules/vue-tsc/bin/vue-tsc.js"), "-p", tsconfig], { stdio: "inherit" });

const OUT = join(STAGING, "out");
const OUT_KIT = join(OUT, relative(ROOT, PKG), "src");
const OUT_UI = join(OUT, relative(ROOT, UI), "src");
const KIT_ENTRY = join(OUT_KIT, "index.d.ts");
const UI_BARREL = join(OUT_UI, "index.d.ts");

// Maps a `@intentic/ui/…` specifier to its emitted declaration via that package's own export map, since a subpath is a
// name, not a directory path.
const uiExports = JSON.parse(readFileSync(join(UI, `package.json`), `utf8`)).exports;
const uiDeclaration = (spec) => {
    const entry = uiExports[spec === `@intentic/ui` ? `.` : `.${spec.slice(`@intentic/ui`.length)}`];
    const source = typeof entry === `string` ? entry : entry?.types;
    return source === undefined
        ? undefined
        : join(OUT_UI, relative(join(UI, `src`), resolve(UI, source)))
              .replace(/\.ts$/u, `.d.ts`)
              .replace(/\.vue$/u, `.vue.d.ts`);
};

// ── 2. Prune the design system's barrel to what the kit re-exports ──
// Keeps a barrel line only if it still names something the kit hands out, dropping heavy dependencies (shiki,
// @primeuix/themes) the kit never uses.
// What the kit re-exports, values and types, read off its own emitted declaration rather than off names.mjs, which
// lists only runtime names.
// The narrowed entry points beside the barrel: each is the same host bridge holding one slice, for logic that wants
// that slice without the component graph attached. Read off package.json's `exports` (every entry with a source
// condition other than `.`), so a new one cannot be published without its bridge. Each needs a `src/<name>.ts` and a
// re-export block in src/index.ts — the bridge below is generated off that block, and extensionUiNames.test.ts fails
// a subpath export the block leaves out.
// The one entry that is code of its own rather than a bridge: what it holds is for a host that lacks it (src/roles.ts).
const CARRIED = `roles`;
const SUBPATHS = Object.entries(JSON.parse(readFileSync(join(PKG, `package.json`), `utf8`)).exports)
    .filter(([key, entry]) => key !== `.` && entry?.[`@intentic/src`] !== undefined)
    .map(([key]) => key.slice(`./`.length));

// `runtimeOnly` leaves out type-only names (`export type { … }`, `type X`): a bridge that wrote one as a runtime
// constant would hand an extension an `undefined` under a type's name.
const exportedNames = (source, fromPattern, runtimeOnly = false) => {
    const names = new Set();
    for (const statement of source.matchAll(/export\s+(type\s+)?\{([^}]*)\}\s+from\s+"([^"]+)";?/gu)) {
        if (!fromPattern.test(statement[3]) || (runtimeOnly && statement[1] !== undefined)) {
            continue;
        }
        for (const entry of statement[2].split(`,`).map((part) => part.trim())) {
            if (entry !== `` && !(runtimeOnly && /^type\s/u.test(entry))) {
                names.add((/^(\w+)\s+as\s+/u.exec(entry)?.[1] ?? entry).replace(/^type\s+/u, ``));
            }
        }
    }
    return names;
};
const wanted = exportedNames(readFileSync(KIT_ENTRY, `utf8`), /^@intentic\/ui/u);

const prunedBarrel = (source) => {
    const kept = [];
    for (const statement of source.matchAll(/export\s+(type\s+)?\{([^}]*)\}\s+from\s+"([^"]+)";?/gu)) {
        const [, typeOnly, names, from] = statement;
        const survivors = names
            .split(`,`)
            .map((entry) => entry.trim())
            .filter((entry) => entry !== ``)
            .filter((entry) => wanted.has((/\bas\s+(\w+)$/u.exec(entry)?.[1] ?? entry).replace(/^type\s+/u, ``)));
        if (survivors.length > 0) {
            kept.push(`export ${typeOnly ?? ``}{ ${survivors.join(`, `)} } from "${from}";`);
        }
    }
    return `${kept.join(`\n`)}\n`;
};
const barrelBefore = readFileSync(UI_BARREL, `utf8`);
writeFileSync(UI_BARREL, prunedBarrel(barrelBefore));
log(`pruned the design-system barrel: ${barrelBefore.split(`\n`).length} lines → ${readFileSync(UI_BARREL, `utf8`).split(`\n`).length}`);

// ── 3. Keep only what the kit's entry can actually reach ──
const reachable = new Set();
const externals = new Map();
const resolveRelative = (from, spec) => {
    const base = resolve(dirname(from), spec.replace(/\.js$/u, ``));
    for (const candidate of [`${base}.d.ts`, join(base, `index.d.ts`)]) {
        if (existsSync(candidate)) {
            return candidate;
        }
    }
    return undefined;
};
// A bare `@intentic/ui…` specifier points at the tree emitted above, not at anything a consumer will install; step 4
// rewrites it to a relative path.
const resolveUi = (spec) => {
    const declaration = uiDeclaration(spec);
    return declaration !== undefined && existsSync(declaration) ? declaration : undefined;
};
const walk = (file) => {
    if (reachable.has(file)) {
        return;
    }
    reachable.add(file);
    // `import("…")` too: an inferred type (a recipe's, say) is emitted as an inline import, not a `from` clause, and
    // a package reached only that way would otherwise ship unnamed and resolve to nothing in a consumer.
    for (const match of readFileSync(file, `utf8`).matchAll(/(?:from\s+|import\()"([^"]+)"/gu)) {
        const spec = match[1];
        const next = spec.startsWith(`.`) ? resolveRelative(file, spec) : spec.startsWith(`@intentic/ui`) ? resolveUi(spec) : undefined;
        if (next !== undefined) {
            walk(next);
        } else if (!spec.startsWith(`.`) && !spec.startsWith(`@intentic/`)) {
            externals.set(spec, (externals.get(spec) ?? 0) + 1);
        }
    }
};
walk(KIT_ENTRY);
for (const subpath of SUBPATHS) {
    walk(join(OUT_KIT, `${subpath}.d.ts`));
}

// Published as two directories side by side, `types/extension-ui/src/…` and `types/ui/src/…`, since `rootDir` is the
// repository and the emit is nested by workspace directory.
const published = (file) => {
    for (const [emitted, name] of [
        [OUT_KIT, `extension-ui`],
        [OUT_UI, `ui`],
    ]) {
        const within = relative(emitted, file);
        if (within !== `` && !within.startsWith(`..`) && !isAbsolute(within)) {
            return join(DIST, `types`, name, `src`, within);
        }
    }
    throw new Error(`reachable declaration outside the kit and the design system: ${file}`);
};

for (const file of reachable) {
    const target = published(file);
    mkdirSync(dirname(target), { recursive: true });
    cpSync(file, target);
}
log(`kept ${reachable.size} of the emitted declarations`);

// ── 4. Point the kit's own declarations at the vendored copy ──
// `@intentic/ui` is not something a consumer can install, so the published declarations must not name it.
for (const name of [`index.d.ts`, ...SUBPATHS.map((subpath) => `${subpath}.d.ts`)]) {
    const file = join(DIST, `types/extension-ui/src`, name);
    const rewritten = readFileSync(file, `utf8`).replaceAll(/"(@intentic\/ui(?:\/[^"]*)?)"/gu, (_, spec) => {
        const declaration = uiDeclaration(spec);
        if (declaration === undefined || !existsSync(declaration)) {
            throw new Error(`${name} imports ${spec}, which @intentic/ui does not export as a file this build emitted.`);
        }
        // A module specifier, so in forward slashes whatever relative() spells it with (backslashes on Windows).
        const rel = relative(dirname(file), published(declaration).replace(/\.d\.ts$/u, `.js`)).replaceAll(`\\`, `/`);
        return `"${rel.startsWith(`.`) ? rel : `./${rel}`}"`;
    });
    writeFileSync(file, rewritten);
}

// ── 5. The runtime: the host bridge ──
// `what` names what the module hands out, for the error a page without the bridge reads; answers how many names it holds.
const bridge = (module, names, heading, what) => {
    const bindings = names.filter((name) => /^[A-Za-z_$][A-Za-z0-9_$]*$/u.test(name)).toSorted();
    writeFileSync(
        join(DIST, `${module}.js`),
        [
            `// Generated by scripts/build.mjs: do not edit.`,
            ...heading,
            `const host = globalThis.__intenticHost;`,
            `if (host === undefined) {`,
            `    throw new Error("@intentic/extension-ui was loaded outside an intentic host: its ${what} come from the app, not from this package.");`,
            `}`,
            `const m = host.modules["@intentic/extension-ui"];`,
            ...bindings.map((name) => `export const ${name} = m[${JSON.stringify(name)}];`),
            ``,
        ].join(`\n`),
    );
    return bindings.length;
};
const barrelCount = bridge(
    `index`,
    [...extensionUiNames],
    [
        `/* The kit is HOST-PROVIDED. These components must be the shell's own instances: a second copy would`,
        ` * render unthemed, outside the app's reactivity and outside its one query cache, so this module reads`,
        ` * them off the bridge the host publishes rather than containing any. Marking "@intentic/extension-ui"`,
        ` * external in your bundler is the tidier route (the app's import map answers it); this file is what makes`,
        ` * forgetting to do that harmless instead of silent. */`,
    ],
    `components`,
);

// One bridge per narrowed entry point, each holding the names index.ts re-exports from that file, so a subpath and
// the barrel can never disagree about what it carries.
const indexTypes = readFileSync(join(DIST, `types/extension-ui/src/index.d.ts`), `utf8`);
const subpathCounts = SUBPATHS.filter((subpath) => subpath !== CARRIED).map((subpath) => {
    const names = [...exportedNames(indexTypes, new RegExp(`/${subpath}\\.js$`, `u`), true)];
    return `dist/${subpath}.js: ${bridge(subpath, names, [`// The kit's ${subpath} entry point, off the same host bridge as ./index.js.`], `helpers`)}`;
});

// Everything it needs is in the file but the kit itself, which an extension's own build leaves to the host.
const carried = await rolldown({
    input: join(PKG, `src/${CARRIED}.ts`),
    external: [`@intentic/extension-ui`],
    platform: `neutral`,
    logLevel: `warn`,
    resolve: { mainFields: [`module`, `main`] },
    // An extension's own build is a library's, which leaves this for a later bundler to answer, and none comes.
    transform: { define: { "process.env.NODE_ENV": JSON.stringify(`production`) } },
});
const { output } = await carried.write({ file: join(DIST, `${CARRIED}.js`), format: `esm`, minify: true });
// A browser has no `process`: a view that met one crashed as it drew (2026-12-30, "process is not defined").
if (/\bprocess\./u.test(output[0].code)) {
    throw new Error(`dist/${CARRIED}.js reads \`process\`, which no browser has: answer it in \`define\` above`);
}
subpathCounts.push(`dist/${CARRIED}.js: ${Math.round(output[0].code.length / 1024)} KB`);

// ── 6. Put it in place ──
// File by file, each by a rename, so whoever reads dist/ meanwhile finds every file there, old or new. The folder itself
// stays: in a sandbox it is a mount point, which cannot be renamed over.
const filesUnder = (dir) =>
    readdirSync(dir, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => relative(dir, join(entry.parentPath, entry.name)));
const made = new Set(filesUnder(DIST));
const suffix = `.${basename(STAGING)}.tmp`;
for (const file of made) {
    const target = join(PUBLISHED, file);
    mkdirSync(dirname(target), { recursive: true });
    cpSync(join(DIST, file), `${target}${suffix}`);
    renameSync(`${target}${suffix}`, target);
}
for (const file of filesUnder(PUBLISHED)) {
    // Another run's half-placed file is that run's to rename.
    if (!made.has(file) && !file.endsWith(`.tmp`)) {
        rmSync(join(PUBLISHED, file), { force: true });
    }
}
log([`dist/index.js: ${barrelCount} exports`, ...subpathCounts].join(` · `));
log(`external packages the published types need: ${[...externals.keys()].toSorted().join(`, `)}`);
