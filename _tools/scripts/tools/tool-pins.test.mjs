// Pins the rewrites a tool bump rides on. The dangerous ones are the lines that carry two values at once: a Dockerfile
// `case` arm holding ripgrep's and jq's checksums side by side, and a `cloudflared:<version>@sha256:<digest>` reference.
// A pattern that catches its neighbour there is not noticed by the `tool-pins` check (both sites still read back one
// value each); it is noticed by an image build that refuses a checksum, after the pull request merged.
import assert from "node:assert/strict";
import { test } from "node:test";
import { versionOfTag } from "../engines/upstream.mjs";
import { chromiumPins, rewrite, toolPin } from "./tool-pins.mjs";

const patternOf = (id, carries, file) =>
    toolPin(id).sites.find((spot) => spot.carries === carries && (file === undefined || spot.file === file)).pattern;

const A = "a".repeat(64);
const B = "b".repeat(64);
const C = "c".repeat(64);
const D = "d".repeat(64);
const ARMS = `    case "$arch" in \\
      amd64) target=x86_64-unknown-linux-musl; rg_sha=${A}; jq_sha=${B} ;; \\
      arm64) target=aarch64-unknown-linux-musl; rg_sha=${C}; jq_sha=${D} ;; \\
    esac; \\
`;

test("a checksum moves on its own architecture's arm and leaves its neighbour on the line alone", () => {
    const { text, count } = rewrite(ARMS, patternOf("jq", "sha256:amd64"), "e".repeat(64));
    assert.equal(count, 1);
    assert.match(text, new RegExp(`rg_sha=${A}; jq_sha=${"e".repeat(64)}`));
    assert.match(text, new RegExp(`rg_sha=${C}; jq_sha=${D}`));
});

test("ripgrep's arm64 checksum is found past the amd64 arm, not on it", () => {
    const { text, count } = rewrite(ARMS, patternOf("ripgrep", "sha256:arm64"), "f".repeat(64));
    assert.equal(count, 1);
    assert.match(text, new RegExp(`amd64\\) target=x86_64-unknown-linux-musl; rg_sha=${A}`));
    assert.match(text, new RegExp(`arm64\\) target=aarch64-unknown-linux-musl; rg_sha=${"f".repeat(64)}`));
});

test("an image reference moves its tag and its digest as two values, and a test's fake digest is no pin", () => {
    const compose = "_tools/selfhost/platform/docker-compose.yml";
    for (const [id, file, version, next, line] of [
        ["cloudflared", compose, "2026.9.3", "2026.10.0", `        image: cloudflare/cloudflared:2026.9.3@sha256:${A}\n`],
        [
            "bun",
            "_sandbox/sandbox/Dockerfile",
            "1.4.3",
            "1.4.4",
            `COPY --from=oven/bun:1.4.3-slim@sha256:${A} /usr/local/bin/bun /usr/local/bin/bun\n`,
        ],
    ]) {
        const tagged = rewrite(line, patternOf(id, "version", file), next);
        const digested = rewrite(tagged.text, patternOf(id, "digest", file), B);
        assert.deepEqual([tagged.count, digested.count], [1, 1]);
        assert.equal(digested.text, line.replace(version, next).replace(A, B));
    }
    assert.equal(rewrite(`image: "cloudflare/cloudflared:2026.9.3@sha256:aaaa"`, patternOf("cloudflared", "version", compose), "2026.10.0").count, 0);
});

// pnpm-workspace.yaml names bun three ways: the catalog's version, the release-age exclusions, and `bun: true` under
// allowBuilds, which is a switch and no version.
test("bun's catalog entry and its exclusions move together, and allowBuilds' `bun: true` stays", () => {
    const yaml = `minimumReleaseAgeExclude:\n  - "@oven/bun-linux-x64@1.4.3"\n  - bun@1.4.3\nallowBuilds:\n  bun: true\ncatalog:\n  entries:\n    bun: 1.4.3\n`;
    const [catalog, exclusions] = toolPin("bun").sites.filter((spot) => spot.file === "pnpm-workspace.yaml");
    const excluded = rewrite(yaml, exclusions.pattern, "1.4.4");
    const both = rewrite(excluded.text, catalog.pattern, "1.4.4");
    assert.equal(excluded.count, 2);
    assert.equal(both.count, 1);
    assert.equal(both.text, yaml.replaceAll("1.4.3", "1.4.4"));
});

// The desktop app checks the Bun it fetches against these, so one moved to another platform's line would refuse every
// download on both.
test("a platform's Bun integrity moves on its own line, and its version beside them", () => {
    const file = "_devices/host-agents/src/bun.ts";
    const [X, Y, Z] = ["x", "y", "z"].map((letter) => `sha512-${letter.repeat(86)}==`);
    const source = `const BUN_VERSION = \`1.4.3\`;\n    "linux-x64": { pkg: \`bun-linux-x64\`, integrity: \`${X}\` },\n    "linux-arm64": { pkg: \`bun-linux-aarch64\`, integrity: \`${Y}\` },\n`;
    const versioned = rewrite(source, patternOf("bun", "version", file), "1.4.4");
    const moved = rewrite(versioned.text, patternOf("bun", "integrity:bun-linux-aarch64", file), Z);
    assert.equal(versioned.count, 1);
    assert.equal(moved.count, 1);
    assert.equal(moved.text, source.replace("1.4.3", "1.4.4").replace(Y, Z));
});

// The browser's build is named by its version and its recipe, and one that is missing for a platform is no build to pin:
// the image is made for both.
test("the browser's pins are read from what its workflow published, for the version asked of both platforms", () => {
    const newest = { name: "chrome-156.0.8078.159-ca4584cf", chromium: "156.0.8078.159", linux64: { sha256: A }, "linux-arm64": { sha256: B } };
    assert.deepEqual(chromiumPins(newest, "156.0.8078.159"), { build: "ca4584cf", "sha256:amd64": A, "sha256:arm64": B });
    assert.equal(chromiumPins(newest, "157.0.8100.10"), undefined);
    assert.equal(chromiumPins({ ...newest, "linux-arm64": undefined }, "156.0.8078.159"), undefined);
});

test("the browser's checksum moves on its own architecture's line of the pack, not the desktop driver's beside it", () => {
    const text = `      amd64) label=linux-x86_64; cua_sha=${A} ;;\n      amd64) platform=linux64; chromium_sha=${B} ;;\n`;
    const moved = rewrite(text, patternOf("chromium", "sha256:amd64"), C);
    assert.equal(moved.count, 1);
    assert.equal(moved.text, text.replace(B, C));
});

test("a release tag reads as a version only behind its declared prefix", () => {
    assert.equal(versionOfTag("v2.102.0"), "2.102.0");
    assert.equal(versionOfTag("15.2.0"), "15.2.0");
    assert.equal(versionOfTag("jq-1.8.2", "jq-"), "1.8.2");
    assert.equal(versionOfTag("docker-v29.9.0", "docker-v"), "29.9.0");
    assert.equal(versionOfTag("api/v1.53.0", "docker-v"), undefined);
});
