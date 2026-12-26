// Pins which bun a package's tests run under, on Windows too, where the wrong one does not start.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { installedBun } from "./installed-bun.mjs";

const among = (...paths) => ({ canStart: (path) => paths.includes(path) });

test("the package's own bun comes before the workspace root's, and PATH's only without either", () => {
    const own = "/w/_devices/machine/node_modules/.bin/bun";
    const root = "/w/node_modules/.bin/bun";
    const from = "/w/_devices/machine";
    assert.equal(installedBun(from, { platform: "linux", ...among(own, root) }), own);
    assert.equal(installedBun(from, { platform: "linux", ...among(root) }), root);
    assert.equal(installedBun(from, { platform: "linux", ...among() }), "bun");
});

test("on Windows it is the bun.exe of the package, never what pnpm puts in .bin", () => {
    const exe = "/w/node_modules/bun/bin/bun.exe";
    assert.equal(installedBun("/w/_devices/machine", { platform: "win32", ...among("/w/node_modules/.bin/bun", exe) }), exe);
});

test("this checkout has a bun at the path Windows is given, and it runs", () => {
    const bun = installedBun(import.meta.dirname, { platform: "win32" });
    assert.match(bun, /bun\.exe$/u);
    assert.match(spawnSync(bun, ["--version"], { encoding: "utf8" }).stdout, /^\d+\.\d+/u);
});
