// Pins that the `tools` stage is never an untagged image: the host's disk relief runs `docker image prune -f` on its own
// schedule, and a stage exported without a name was deleted while it still unpacked (rog, 2026-12-22). `docker` is a stub
// on PATH that records its arguments, and the steps before the build are stubs too, so nothing is built.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";

const SCRIPTS = join(import.meta.dirname, "..");
const ID = `sha256:${"ab".repeat(32)}`;
const TOOLS_TAG = `box:tools-${"ab".repeat(6)}`;

const DOCKER = `#!/usr/bin/env bash
echo "docker $*" >> "$STUB_LOG"
case "$1" in
    info) echo "$STUB_DRIVER" ;;
    images) printf '%s\\n' box:dev box:tools-building box:tools-0123456789ab ${TOOLS_TAG} ;;
    build)
        while [ $# -gt 0 ]; do
            [ "$1" = --iidfile ] && printf '%s' ${ID} > "$2"
            shift
        done ;;
esac
`;

const PNPM = `#!/usr/bin/env bash
echo "pnpm $*" >> "$STUB_LOG"
`;

let root;
let log;

beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "build-sandbox-image-test-"));
    log = join(root, "calls.log");
    const image = join(root, "_tools/scripts/image");
    for (const dir of [image, join(root, "bin"), join(root, ".image-out")]) {
        mkdirSync(dir, { recursive: true });
    }
    writeFileSync(join(root, "pnpm-workspace.yaml"), "");
    cpSync(join(SCRIPTS, "lib"), join(root, "_tools/scripts/lib"), { recursive: true });
    cpSync(join(SCRIPTS, "image/build-sandbox-image.sh"), join(image, "build-sandbox-image.sh"));
    writeFileSync(join(image, "prepare-image-trees.sh"), `echo "prepare-image-trees" >> "$STUB_LOG"\n`);
    writeFileSync(join(image, "compose-image-dockerfile.mjs"), "");
    writeFileSync(join(image, "release-parts.mjs"), `process.stdout.write('{"program":"p1"}');\n`);
    writeFileSync(join(root, "bin/docker"), DOCKER, { mode: 0o755 });
    writeFileSync(join(root, "bin/pnpm"), PNPM, { mode: 0o755 });
    writeFileSync(log, "");
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

const build = (driver) => {
    const result = spawnSync("bash", [join(root, "_tools/scripts/image/build-sandbox-image.sh"), "box:dev"], {
        encoding: "utf8",
        env: {
            ...process.env,
            PATH: `${join(root, "bin")}:${process.env.PATH}`,
            HOME: root,
            DOCKER_CONFIG: join(root, "none"),
            STUB_LOG: log,
            STUB_DRIVER: driver,
        },
    });
    assert.equal(result.status, 0, result.stderr);
    return readFileSync(log, "utf8")
        .split("\n")
        .filter((line) => line !== "");
};

for (const [store, driver, named] of [
    ["the containerd store", '[["driver-type","io.containerd.snapshotter.v1"]]', "--output type=image,name=box:tools-building,"],
    ["a classic store", '[["Backing Filesystem","extfs"]]', "-t box:tools-building "],
]) {
    test(`on ${store} the tools stage is exported under a name, then tagged by its id`, () => {
        const calls = build(driver);
        assert.equal(calls.indexOf("pnpm install --frozen-lockfile --prefer-offline"), 0, calls.join("\n"));
        assert.ok(calls.indexOf("pnpm install --frozen-lockfile --prefer-offline") < calls.indexOf("prepare-image-trees"));
        const [tools, image] = calls.filter((line) => line.startsWith("docker build "));
        assert.ok(tools.includes("--target tools"), tools);
        assert.ok(tools.includes(named), tools);
        assert.ok(image.includes(`--label dev.intentic.tools=${TOOLS_TAG} `), image);
        assert.ok(image.includes('--label dev.intentic.program={"program":"p1"} '), image);
        // The building name goes only once the id's own tag holds the image, with the tags of earlier builds.
        assert.ok(calls.indexOf(`docker tag ${ID} ${TOOLS_TAG}`) < calls.indexOf("docker rmi box:tools-building"));
        assert.deepEqual(
            calls.filter((line) => line.startsWith("docker rmi ")),
            ["docker rmi box:tools-building", "docker rmi box:tools-0123456789ab"],
        );
    });
}
