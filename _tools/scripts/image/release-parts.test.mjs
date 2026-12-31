import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { unplaced } from "./program-layout.mjs";
import { copiesOf, releaseParts, treesHash } from "./release-parts.mjs";

const DOCKERFILE = `FROM node:26 AS tools
COPY _sandbox/tool /usr/local/bin/tool
FROM tools AS runtime
COPY --link --from=trees layers/sandbox-deps/ /
COPY --from=trees sandbox /opt/sandbox
COPY --from=trees netd /opt/sandbox/netd
COPY _sandbox/sandbox/claude-policy /opt/intentic-claude-policy
COPY --chmod=755 \\
    _sandbox/sandbox/bin/quiet \\
    _sandbox/sandbox/bin/vpn \\
    /usr/local/bin/
COPY _sandbox/sandbox/docker-entrypoint.sh /usr/local/bin/
RUN chmod +x /opt/sandbox/dist/main.js
`;

// A checkout with only what the label reads.
const checkout = () => {
    const root = mkdtempSync(join(tmpdir(), "release-parts-"));
    const put = (path, text) => {
        mkdirSync(join(root, path, ".."), { recursive: true });
        writeFileSync(join(root, path), text);
    };
    put(".image-out/sandbox/dist/main.js", "one");
    put(".image-out/layers/sandbox-deps/opt/sandbox/node_modules/.pnpm/zod@4/index.js", "zod");
    put(".image-out/netd/intentic-netd", "netd");
    put("_sandbox/sandbox/claude-policy/managed-settings.json", "{}");
    put("_sandbox/sandbox/bin/quiet", "quiet");
    put("_sandbox/sandbox/bin/vpn", "vpn");
    put("_sandbox/sandbox/docker-entrypoint.sh", "exec netd");
    put(
        "_sandbox/sandbox/system-changes.json",
        JSON.stringify({ format: 1, inputs: {}, changes: [{ revision: 1, why: "x", needed: true, urgent: false }] }),
    );
    return { root, put, parts: () => releaseParts(root, join(root, ".image-out"), DOCKERFILE), gone: () => rmSync(root, { recursive: true }) };
};

const moved = (a, b) => Object.keys(a).filter((name) => JSON.stringify(a[name]) !== JSON.stringify(b[name]));

test("each part's identity moves with what it holds and with nothing else", async () => {
    const { put, parts, gone } = checkout();
    try {
        const first = await parts();
        assert.deepEqual({ system: first.system, needs: first.needs, urgent: first.urgent }, { system: 1, needs: 1, urgent: 0 });
        assert.deepEqual(await parts(), first);
        for (const [path, part] of [
            [".image-out/sandbox/dist/main.js", "program"],
            ["_sandbox/sandbox/bin/vpn", "program"],
            [".image-out/layers/sandbox-deps/opt/sandbox/node_modules/.pnpm/zod@4/index.js", "deps"],
            [".image-out/netd/intentic-netd", "netd"],
            [".image-out/netd/intentic-run-holder", "program"],
            ["_sandbox/sandbox/docker-entrypoint.sh", "entrypoint"],
            ["_sandbox/sandbox/claude-policy/managed-settings.json", "runtime"],
        ]) {
            const before = await parts();
            put(path, "another");
            assert.deepEqual(moved(before, await parts()), [part], path);
        }
    } finally {
        gone();
    }
});

test("a tree's hash holds names, permissions and links, and says when a source is missing", async () => {
    const { root, put, gone } = checkout();
    try {
        const at = join(root, "tree");
        put("tree/a", "x");
        const hash = () => treesHash([[at, "tree"]]);
        const seen = new Set([await hash()]);
        chmodSync(join(at, "a"), 0o755);
        seen.add(await hash());
        symlinkSync("a", join(at, "b"));
        seen.add(await hash());
        rmSync(join(at, "b"));
        symlinkSync("c", join(at, "b"));
        seen.add(await hash());
        seen.add(await treesHash([[join(root, "nowhere"), "tree"]]));
        assert.equal(seen.size, 5);
    } finally {
        gone();
    }
});

test("only what the runtime stage copies is the program's", () => {
    assert.deepEqual(
        copiesOf(DOCKERFILE).map((copy) => copy.join(" ")),
        [
            "trees layers/sandbox-deps/",
            "trees sandbox",
            "trees netd",
            "repository _sandbox/sandbox/claude-policy",
            "repository _sandbox/sandbox/bin/quiet",
            "repository _sandbox/sandbox/bin/vpn",
            "repository _sandbox/sandbox/docker-entrypoint.sh",
        ],
    );
});

test("a path the program's layout has no place for is named", () => {
    assert.deepEqual(unplaced(["/opt/sandbox", "/usr/local/bin/vpn", "/root/.claude/skills/fleet", "/usr/local/bin/lib/x", "/opt/other"]), [
        "/usr/local/bin/lib/x",
        "/opt/other",
    ]);
});
