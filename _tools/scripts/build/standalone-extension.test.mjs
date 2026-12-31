// Pins what a registry extension's standalone folder promises: the files its manifest names, links that still resolve
// once it leaves this repository, and bundles a clone can run.
import assert from "node:assert/strict";
import { test } from "node:test";
import { promisedBy, standaloneReadme, unresolved } from "./standalone-extension.mjs";

test("every file a manifest names is promised: its bundles, its process, its tools, its skills", () => {
    const manifest = {
        entry: "dist/extension.js",
        contributes: {
            bin: "dist/bin",
            processes: [
                { name: "gateway", command: "node dist/gateway.js", module: "dist/gateway.js" },
                { name: "feed", command: "node dist/feed.js", module: "dist/feed-hosted.js" },
            ],
            capabilities: [{ id: "chat", skill: "skills/chat/SKILL.md" }, { id: "plain" }],
        },
    };
    assert.deepEqual(promisedBy(manifest), ["dist/extension.js", "dist/bin", "dist/gateway.js", "dist/feed.js", "dist/feed-hosted.js", "skills/chat/SKILL.md"]);
    assert.deepEqual(promisedBy({ server: "dist/server.js" }), ["dist/server.js"]);
});

test("a README link the folder does not carry goes to the source it was written in, and the rest stay", () => {
    const text = "[a](src/main.ts) [b](../README.md#delivery) [c](skills/chat/SKILL.md) [d](https://example.com/x) [e](#commands)";
    assert.equal(
        standaloneReadme(text, "_extensions/chat", (path) => path.startsWith("skills/")),
        "[a](https://github.com/intentic/intentic/blob/main/_extensions/chat/src/main.ts) " +
            "[b](https://github.com/intentic/intentic/blob/main/_extensions/README.md#delivery) [c](skills/chat/SKILL.md) [d](https://example.com/x) [e](#commands)",
    );
});

test("a bundle may import Node's modules, its own chunks and an optional native module, and nothing else", () => {
    const source = `import{a}from"node:fs";import b from"crypto";import{c}from"./assets/c.js";const d=()=>import("sharp");import{e}from"zod";`;
    assert.deepEqual(unresolved(source), ["zod"]);
});
