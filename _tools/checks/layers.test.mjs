// Pins how a layer table places a module (lib/layers.mjs) and what the boundary checks build from it
// (lib/daemon-graph.mjs, lib/editor-graph.mjs, lib/crate-graph.mjs): an upward import is counted per edge in sites, a downward one is never
// a finding, and a cycle is looked for only among imports that stay in one layer, or between the subunits of a unit
// `subunits` lists.
import assert from "node:assert/strict";
import { test } from "node:test";
import { crateImports, crateLayering } from "./lib/crate-graph.mjs";
import { DAEMON_LAYERS } from "./lib/daemon-layers.mjs";
import { daemonGraphs, placeInDaemon } from "./lib/daemon-graph.mjs";
import { EDITOR_LAYERS } from "./lib/editor-layers.mjs";
import { editorLayering, placeInEditor } from "./lib/editor-graph.mjs";
import { layering, partOf } from "./lib/layers.mjs";

test("the longest unit wins: a directory, a subdirectory, or a module named without its extension", () => {
    const { placeOf, top } = layering([
        { name: "low", units: ["lib", "shell/window", "views/registry"] },
        { name: "high", units: ["shell", "views"] },
    ]);
    assert.equal(top, 2);
    assert.equal(placeOf("lib/a.ts")?.layer, 0);
    assert.equal(placeOf("shell/window/useLayout.ts")?.unit, "shell/window");
    assert.equal(placeOf("shell/Shell.vue")?.unit, "shell");
    assert.equal(placeOf("views/registry.ts")?.unit, "views/registry");
    assert.equal(placeOf("views/registryAdmin.ts")?.unit, "views");
    assert.equal(placeOf("other/x.ts"), undefined);
});

test("no unit is placed twice in either table", () => {
    for (const table of [DAEMON_LAYERS, EDITOR_LAYERS]) {
        const units = table.flatMap(({ units: listed }) => listed);
        assert.deepEqual(
            units.filter((unit, index) => units.indexOf(unit) !== index),
            [],
        );
    }
});

test("a daemon route or testing module is the surface above every layer, a root file is in none, a runtime its own subsystem", () => {
    assert.equal(placeInDaemon("app.ts"), undefined);
    assert.equal(placeInDaemon("secrets/secrets.routes.ts")?.kind, "surface");
    assert.equal(placeInDaemon("system/resources/resources-slice.testing.ts")?.kind, "surface");
    assert.equal(placeInDaemon("runtimes/claude/claude-usage.ts")?.unit, "runtimes/claude");
    assert.equal(placeInDaemon("store/json-file.ts")?.layer, 0);
    assert.equal(placeInDaemon("brand-new/x.ts")?.layer, undefined);
});

test("the daemon's graph counts upward sites, ignores downward ones and finds cycles within one layer", () => {
    const src = "/src";
    const at = (path, text) => ({ file: `${src}/${path}`, text });
    const { upward, upwardSites, cycles, unplaced } = daemonGraphs(src, [
        // host -> foundation: down, never a finding.
        at("secrets/a.ts", 'import { x } from "../store/x.js";\nimport { c } from "../conversations/c.js";'),
        // host -> agent: up, twice from one file.
        at("secrets/b.ts", 'import { c } from "../conversations/c.js";\nimport type { T } from "../agent/t.js";'),
        // host <-> host: a same-layer cycle.
        at("auth/a.ts", 'import { g } from "../git/g.js";'),
        at("git/g.ts", 'import { a } from "../auth/a.js";'),
        // A non-route module importing a route module reaches up into the surface.
        at("needs/n.ts", 'import { upsert } from "../secrets/secrets.routes.js";'),
        // The surface may import anything.
        at("secrets/secrets.routes.ts", 'import { r } from "../bootstrap/r.js";'),
        at("brand-new/x.ts", 'import { a } from "../auth/a.js";'),
    ]);
    assert.deepEqual(Object.fromEntries(upward), { "secrets -> conversations": 2, "needs -> secrets surface": 1 });
    assert.deepEqual(upwardSites.get("secrets -> conversations"), ["secrets/a.ts:2", "secrets/b.ts:1"]);
    assert.deepEqual([...cycles.cycleEdges.keys()].sort(), ["auth -> git", "git -> auth"]);
    assert.deepEqual([...unplaced], ["brand-new"]);
});

test("the editor's features and workbench are shelves, one layer each but every subdirectory its own unit", () => {
    assert.equal(placeInEditor("main.ts"), undefined);
    assert.equal(placeInEditor("features/chat/panel/ChatPane.vue")?.unit, "features/chat");
    assert.equal(placeInEditor("workbench/window/useLayout.ts")?.unit, "workbench/window");
    assert.equal(placeInEditor("shell/window/PoppablePanels.vue")?.unit, "shell");
    assert.equal(placeInEditor("shell/ShellDesktop.vue")?.unit, "shell");
    // Each shelf above the last.
    const shelves = ["client/sandbox/useSandbox.ts", "components/X.vue", "workbench/window/useLayout.ts", "models/fleet/x.ts", "parts/fleet/x.vue", "features/chat/x.ts", "shell/ShellDesktop.vue"];
    const layers = shelves.map((path) => placeInEditor(path)?.layer);
    assert.deepEqual(layers, [...new Set(layers)].toSorted((a, b) => a - b));

    const { upward, cycles } = editorLayering(
        new Map([
            ["lib/useApi.ts", 'import { auth } from "../features/auth/auth";'],
            ["features/auth/auth.ts", 'import { layout } from "../../workbench/window/useLayout";\nimport { b } from "../billing/b";'],
            ["features/billing/b.ts", 'import { auth } from "../auth/auth";'],
            ["workbench/window/useLayout.ts", "export const layout = 1;"],
            ["shell/ShellDesktop.vue", '<script setup lang="ts">\nimport { auth } from "../features/auth/auth";\n</script>'],
        ]),
    );
    assert.deepEqual(Object.fromEntries(upward), { "lib -> features/auth": 1 });
    assert.deepEqual([...cycles.cycleEdges.keys()].sort(), ["features/auth -> features/billing", "features/billing -> features/auth"]);
});

test("inside a unit layers.json's subunits lists, a cycle between its subdirectories is found, and the root files are one more subunit", () => {
    assert.equal(partOf("agent", "agent/turn/run.ts"), "agent/turn");
    assert.equal(partOf("agent", "agent/agent-slice.ts"), "agent");
    assert.equal(partOf("features/chat", "features/chat/panel/deep/ChatPane.vue"), "features/chat/panel");
    const src = "/src";
    const at = (path, text) => ({ file: `${src}/${path}`, text });
    const { partCycles } = daemonGraphs(src, [
        at("agent/turn/run.ts", 'import { q } from "../queue/q.js";'),
        at("agent/queue/q.ts", 'import { s } from "../slice.js";'),
        at("agent/slice.ts", 'import { r } from "./turn/run.js";'),
    ]);
    assert.deepEqual([...partCycles.cycleEdges.keys()].sort(), ["agent -> agent/turn", "agent/queue -> agent", "agent/turn -> agent/queue"]);
});

test("a type-only way back closes no cycle between subunits", () => {
    const src = "/src";
    const at = (path, text) => ({ file: `${src}/${path}`, text });
    const { partCycles } = daemonGraphs(src, [
        at("agent/turn/run.ts", 'import { q } from "../queue/q.js";'),
        at("agent/queue/q.ts", 'import type { R } from "../turn/run.js";'),
    ]);
    assert.deepEqual([...partCycles.cycleEdges.keys()], []);
});

test("a unit subunits does not list is not looked inside, and an editor unit it lists is", () => {
    const { partCycles } = editorLayering(
        new Map([
            ["features/billing/a/a.ts", 'import { b } from "../b/b";'],
            ["features/billing/b/b.ts", 'import { a } from "../a/a";'],
            ["features/chat/panel/p.ts", 'import { s } from "../stream/s";'],
            ["features/chat/stream/s.ts", 'import { p } from "../panel/p";'],
        ]),
    );
    assert.deepEqual([...partCycles.cycleEdges.keys()].sort(), ["features/chat/panel -> features/chat/stream", "features/chat/stream -> features/chat/panel"]);
});

test("the editor knows no browser, the browser no operating system, and what starts each is above them", () => {
    const table = ["shell/ShellDesktop.vue", "local/browser/BrowserWindow.vue", "shell/os/OsSigns.vue", "local/browser/browserWindow.ts"];
    const layers = table.map((path) => placeInEditor(path)?.layer);
    assert.deepEqual(layers, [...new Set(layers)].toSorted((a, b) => a - b));
    assert.equal(placeInEditor("local/LocalShell.vue")?.layer, placeInEditor("shell/ShellDesktop.vue")?.layer);
    assert.equal(placeInEditor("router/localRoutes.ts")?.layer, placeInEditor("local/browser/browserWindow.ts")?.layer);
});

test("a crate's modules are read off its paths, whatever they are written from, and its suites are not", () => {
    const sources = new Map([
        ["lib.rs", "mod windows;\nmod browser;\nfn run() { browser::open(); }"],
        ["windows.rs", "mod links;\nuse crate::state::{self, AppState};\nfn a() { links::go(); }"],
        [
            "windows/links.rs",
            [
                "//! crate::browser::nothing in prose",
                "use super::{bounds as b, HOME};",
                "use crate::{",
                "    browser::{editor, tabs::Tab},",
                "    state,",
                "};",
                'fn a() { crate::browser::editor::is("crate::os::x"); super::super::os::go(); }',
                "#[cfg(test)]",
                "mod tests {",
                "    use crate::shell;",
                "}",
            ].join("\n"),
        ],
        ["windows/bounds.rs", ""],
        ["browser.rs", ""],
        ["browser/editor.rs", ""],
        ["browser/tabs.rs", ""],
        ["os.rs", ""],
        ["shell.rs", ""],
        ["state.rs", ""],
    ]);
    const named = (module) =>
        crateImports(sources)
            .filter(({ from }) => from === module)
            .map(({ to, line }) => `${to}:${line}`);
    assert.deepEqual(named("windows/links"), ["windows/bounds:2", "windows:2", "browser/editor:3", "browser/tabs:3", "state:3", "os:7"]);
    assert.deepEqual(named("windows"), ["state:2", "windows/links:3"]);
    assert.deepEqual(named(""), ["browser:3"]);

    const { upwardSites, unplaced } = crateLayering(sources, [
        { name: "low", units: ["state", "windows"] },
        { name: "high", units: ["browser", "os"] },
    ]);
    assert.deepEqual(Object.fromEntries(upwardSites), {
        "windows -> browser": ["windows/links.rs:3", "windows/links.rs:3"],
        "windows -> os": ["windows/links.rs:7"],
    });
    assert.deepEqual([...unplaced], []);
});
