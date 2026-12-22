// Pins the rewrites a tool bump rides on. The dangerous ones are the lines that carry two values at once: a Dockerfile
// `case` arm holding ripgrep's and jq's checksums side by side, and a `cloudflared:<version>@sha256:<digest>` reference.
// A pattern that catches its neighbour there is not noticed by the `tool-pins` check (both sites still read back one
// value each); it is noticed by an image build that refuses a checksum, after the pull request merged.
import assert from "node:assert/strict";
import { test } from "node:test";
import { versionOfTag } from "../engines/upstream.mjs";
import { TOOL_PINS, readToolPins, rewrite, toolPin } from "./tool-pins.mjs";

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

const IMAGE = `        image: cloudflare/cloudflared:2026.9.3@sha256:${A}\n`;

test("a cloudflared image reference moves its tag and its digest as two values", () => {
    const file = "_tools/selfhost/platform/docker-compose.yml";
    const tagged = rewrite(IMAGE, patternOf("cloudflared", "version", file), "2026.10.0");
    const digested = rewrite(tagged.text, patternOf("cloudflared", "digest", file), B);
    assert.equal(tagged.count, 1);
    assert.equal(digested.count, 1);
    assert.equal(digested.text, `        image: cloudflare/cloudflared:2026.10.0@sha256:${B}\n`);
});

test("a bun image reference moves its tag and its digest as two values, in a COPY --from as in a FROM", () => {
    const file = "_sandbox/sandbox/Dockerfile";
    const line = `COPY --from=oven/bun:1.4.3-slim@sha256:${A} /usr/local/bin/bun /usr/local/bin/bun\n`;
    const tagged = rewrite(line, patternOf("bun", "version", file), "1.4.4");
    const digested = rewrite(tagged.text, patternOf("bun", "digest", file), B);
    assert.equal(tagged.count, 1);
    assert.equal(digested.count, 1);
    assert.equal(digested.text, `COPY --from=oven/bun:1.4.4-slim@sha256:${B} /usr/local/bin/bun /usr/local/bin/bun\n`);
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

// The tests' own fake references (`@sha256:aaaa`) are not pins and must not read as one.
test("a reference with a fake digest is not a pin site", () => {
    const { count } = rewrite(
        `image: "cloudflare/cloudflared:2026.9.3@sha256:aaaa"`,
        patternOf("cloudflared", "version", "_tools/selfhost/platform/docker-compose.yml"),
        "2026.10.0",
    );
    assert.equal(count, 0);
});

test("a release tag reads as a version only behind its declared prefix", () => {
    assert.equal(versionOfTag("v2.102.0"), "2.102.0");
    assert.equal(versionOfTag("15.2.0"), "15.2.0");
    assert.equal(versionOfTag("jq-1.8.2", "jq-"), "1.8.2");
    assert.equal(versionOfTag("docker-v29.9.0", "docker-v"), "29.9.0");
    assert.equal(versionOfTag("api/v1.53.0", "docker-v"), undefined);
});

// The check reads this too; a tool whose sites disagree, or a derived site that lost its value, has to show here.
test("every pinned tool reads back one version and every value its derivation writes", () => {
    for (const [id, pin] of Object.entries(readToolPins())) {
        assert.deepEqual(pin.problems, [], `${id}'s pins are unreadable or disagree`);
        assert.match(pin.version, /^\d+(\.\d+)+$/, `${id} has no version to read`);
        for (const carries of new Set(toolPin(id).sites.map((spot) => spot.carries))) {
            assert.notEqual(pin[carries], undefined, `${id} carries no ${carries}`);
        }
    }
    assert.ok(TOOL_PINS.length > 0);
});
