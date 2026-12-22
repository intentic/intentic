// Pins that the image carries the extensions _extensions/delivery.json marks `image` and no other: the payload read from
// the marks, and the Dockerfiles' own COPYs, which Docker cannot derive.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { repoRoot } from "../../constants/src/node.mjs";
import { delivered, imagePayload } from "./payload.mjs";

const root = repoRoot(import.meta.url);
const recipe = ["Dockerfile", "image-packs/messaging.Dockerfile"].map((path) => readFileSync(join(root, "_sandbox/sandbox", path), "utf8")).join("\n");
const copied = (pattern) => [...recipe.matchAll(pattern)].map((match) => match[1]).sort();

const image = delivered(root, "image");
const registry = delivered(root, "registry");
const { trees, bundles } = imagePayload(root);
const deployed = [...trees.values()].flatMap((path) => (path.startsWith("extensions/") ? [path.slice("extensions/".length)] : []));

test("the image copies the manifest of every extension marked `image`, and of no other", () => {
    assert.deepEqual(copied(/^COPY _extensions\/([^/\s]+)(?:\/intentic-extension\.json)? /gm), image);
});

test("the image copies each compiled extension the payload builds, as a tree or as its dist", () => {
    assert.deepEqual(copied(/^COPY --from=trees extensions\/([^/\s]+) /gm), deployed.toSorted());
    assert.deepEqual(copied(/^COPY --from=trees extensions\/([^/\s]+)\/dist /gm), bundles.toSorted());
});

test("an extension marked `registry` is in no part of the payload", () => {
    assert.ok(registry.length > 0);
    assert.deepEqual(registry.filter((name) => [...deployed, ...bundles].includes(name) || recipe.includes(`extensions/${name}/`) || recipe.includes(`extensions/${name} `)), []);
});
