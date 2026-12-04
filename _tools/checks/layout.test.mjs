// Pins layout's reading of pnpm-workspace.yaml: an area the `packages:` list leaves out is a set of packages pnpm never
// installs, and a package the list holds out on purpose with a negation is not.
import assert from "node:assert/strict";
import { test } from "node:test";
import { unnamedPackages, workspaceGlobsOf } from "./lib/workspace-graph.mjs";

const WORKSPACE = `packages:
  - "_editor/*"
  # The store shell is installed on its own.
  - "!_editor/ios-app"
  - '_shared/*'

injectWorkspacePackages: true
catalog:
  - "_never/*"
`;

test("the packages: list is read in order, negations kept, and ends at the next top-level key", () => {
    assert.deepEqual(workspaceGlobsOf(WORKSPACE), ["_editor/*", "!_editor/ios-app", "_shared/*"]);
});

test("a package in an area the list leaves out is reported", () => {
    assert.deepEqual(unnamedPackages(workspaceGlobsOf(WORKSPACE), ["_editor/web", "_hosts/relay", "_hosts/edge", "_shared/base"]), [
        "_hosts/relay",
        "_hosts/edge",
    ]);
});

test("a package the list holds out by a negation is named, so it is left alone", () => {
    assert.deepEqual(unnamedPackages(workspaceGlobsOf(WORKSPACE), ["_editor/ios-app", "_editor/web"]), []);
});

test("an area listed by one package only still reports its other packages", () => {
    assert.deepEqual(unnamedPackages(["_tools/checks"], ["_tools/checks", "_tools/nav"]), ["_tools/nav"]);
});
