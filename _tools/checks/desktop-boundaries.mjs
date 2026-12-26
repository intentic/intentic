#!/usr/bin/env node
// The desktop app's native crate against its layers (_editor/desktop-app/src-tauri/layers.json), read by pattern since this
// runs pre-install (lib/crate-graph.mjs): the desktop app knows neither Intentic Browser nor Intentic OS, and the browser
// knows no OS. What a module needs of a higher layer it asks through a trait of seams.rs, which that layer answers. Nothing
// is baselined: the crate holds no upward import.
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { crateLayering } from "./lib/crate-graph.mjs";
import { finish } from "./lib/report.mjs";
import { root } from "./lib/repo.mjs";

const CRATE = "_editor/desktop-app/src-tauri";
const SRC = join(root, CRATE, "src");
// A suite kept in a file of its own (`handed_setup/tests.rs`) may reach anywhere, as one inside its module may.
const SUITE_FILE = /(?:^|\/)tests?\.rs$/u;

const { layers } = JSON.parse(readFileSync(join(root, CRATE, "layers.json"), "utf8"));
const sources = new Map(
    readdirSync(SRC, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile() && entry.name.endsWith(".rs"))
        .map((entry) => relative(SRC, join(entry.parentPath, entry.name)).split(sep).join("/"))
        .filter((path) => !SUITE_FILE.test(path))
        .map((path) => [path, readFileSync(join(SRC, path), "utf8")]),
);

const { imports, upwardSites, unplaced } = crateLayering(sources, layers);
const upward = [...upwardSites].sort(([a], [b]) => a.localeCompare(b)).map(([edge, sites]) => `${edge} (${sites.join(", ")})`);

finish(
    [
        [`A module of the desktop app's crate is in no layer (paths under ${CRATE}/src/). Add it to the one it belongs to in ${CRATE}/layers.json`, [...unplaced].sort()],
        [
            `A module of the desktop app's crate names one of a higher layer (paths under ${CRATE}/src/; the layers are ${CRATE}/layers.json). Ask it through a trait of seams.rs, which the higher layer answers (browser/answers.rs, shell.rs), or move what both need down`,
            upward,
        ],
    ],
    [`desktop-boundaries: ${sources.size} modules in ${layers.length} layers, ${imports.length} imports between them and none upward`],
);
