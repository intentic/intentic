import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";

const repo = join(import.meta.dirname, "../../..");
const image = "_tools/scripts/image";
function fixture(t) {
    const dir = mkdtempSync(join(tmpdir(), "image-native-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    return (path) => join(dir, path);
}

const docker = `#!/usr/bin/env bash
set -eu
[[ "$*" == "buildx version" ]] && exit 0
[[ "$*" == "buildx build "* ]]
for arg in "$@"; do
    case "$arg" in
        NAME=*) name="\${arg#NAME=}" ;;
        *xvfb.Dockerfile) name=Xvfb ;;
        type=local,dest=*) dir="\${arg#type=local,dest=}" ;;
    esac
done
echo "$name" >> "$HOME/calls"
[[ "$name" != "$FAIL" ]] || exit 1
if [[ "$name" == Xvfb ]]; then dir="$dir/opt/castd/bin"; fi
mkdir -p "$dir"
echo "$name binary" > "$dir/$name"
chmod +x "$dir/$name"
`;

const netd = ["intentic-netd", "intentic-run-holder", "intentic-filesd"];
const blood = [...netd, "castd", "castd-bench"];
const all = [...blood, "Xvfb"];

function builds(t) {
    const file = fixture(t);
    writeFileSync(file("docker"), docker, { mode: 0o755 });
    return {
        file,
        run({ hit = true, cache = file("cache"), fail = "" } = {}) {
            writeFileSync(file("calls"), "");
            const result = spawnSync("bash", [join(repo, image, "prepare-native.sh"), file("out")], {
                cwd: repo,
                encoding: "utf8",
                env: {
                    ...process.env,
                    PATH: `${file("")}:${process.env.PATH}`,
                    HOME: file(""),
                    DOCKER_CONFIG: file("none"),
                    IMAGE_NATIVE_CACHE: cache,
                    IMAGE_BLOOD_HIT: String(hit),
                    IMAGE_XVFB_HIT: String(hit),
                    FAIL: fail,
                },
            });
            assert.equal(result.status, fail ? 1 : 0, result.stderr);
            if (!fail) {
                for (const name of all) {
                    const dir = netd.includes(name) ? "netd" : "castd/opt/castd/bin";
                    assert.equal(readFileSync(file(`out/${dir}/${name}`), "utf8"), `${name} binary\n`);
                }
            }
            return readFileSync(file("calls"), "utf8").split("\n").filter(Boolean);
        },
    };
}

test("only exact, complete cache hits bypass Docker and stale outputs are replaced", (t) => {
    const { file, run } = builds(t);
    assert.deepEqual(run({ hit: false }), all);
    rmSync(file("out"), { recursive: true });
    assert.deepEqual(run(), []);
    assert.deepEqual(run({ hit: false }), all);
    assert.deepEqual(run({ cache: "" }), all);
    writeFileSync(file("cache/blood/castd"), "corrupt");
    assert.deepEqual(run(), blood);
    writeFileSync(file("cache/blood/castd"), "castd binary\n");
    rmSync(file("cache/blood/castd-bench"));
    assert.deepEqual(run(), blood);
    assert.deepEqual(run({ fail: "castd" }), [...netd, "castd"]);
});

test("a missing or non-executable Xvfb rebuilds independently, and cache write failures are harmless", (t) => {
    const { file, run } = builds(t);
    assert.deepEqual(run(), all);
    chmodSync(file("cache/xvfb/Xvfb"), 0o644);
    assert.deepEqual(run(), ["Xvfb"]);
    rmSync(file("cache/xvfb/Xvfb"));
    assert.deepEqual(run(), ["Xvfb"]);
    assert.deepEqual(run({ cache: file("calls") }), all);
});

test("the native keys follow Docker's allowlists, paths, permissions and toolchain pins", (t) => {
    const file = fixture(t);
    const put = (path, data = "") => {
        mkdirSync(dirname(file(path)), { recursive: true });
        writeFileSync(file(path), data);
    };
    const context = "_sandbox/castd";
    const ignore = "_tools/blood/build.Dockerfile.dockerignore";
    for (const recipe of ["_tools/blood/build.Dockerfile", `${context}/xvfb.Dockerfile`]) {
        const root = recipe.startsWith(context) ? `${context}/` : "";
        const rules = readFileSync(join(repo, `${recipe}.dockerignore`), "utf8");
        for (const line of rules.split("\n").filter((rule) => rule.startsWith("!"))) {
            const path = root + line.slice(1);
            if (path === "_tools/blood" || path === context) {
                continue;
            }
            put(path);
        }
        put(recipe);
        put(`${recipe}.dockerignore`, rules);
    }
    for (const name of ["build-blood", "build-castd", "build-netd", "prepare-native", "native-cache-keys"]) {
        cpSync(join(repo, image, `${name}.sh`), file(`${image}/${name}.sh`));
    }
    const keys = () =>
        Object.fromEntries(
            execFileSync("bash", [`${image}/native-cache-keys.sh`], { cwd: file(""), encoding: "utf8" })
                .trim()
                .split("\n")
                .map((line) => line.split("=")),
        );
    const source = `${context}/main.blood`;
    put(source);
    const initial = keys();
    assert.match(initial.blood, /^\d{4}-W\d{2}-[a-f0-9]{64}$/u);
    utimesSync(file(source), 1, 1);
    put(`${context}/dist-bin/castd`);
    assert.deepEqual(keys(), initial);
    put(`${context}/patches/xorg-server-xtest-scroll.patch`, "new patch");
    const patched = keys();
    assert.notEqual(patched.xvfb, initial.xvfb);
    assert.equal(patched.blood, initial.blood);
    put(source, "changed");
    const changed = keys();
    assert.notEqual(changed.blood, initial.blood);
    assert.equal(changed.xvfb, patched.xvfb);
    chmodSync(file(source), 0o755);
    const mode = keys();
    assert.notEqual(mode.blood, changed.blood);
    put("_tools/blood/pins.env", "BLOOD_VERSION=next");
    const pinned = keys();
    assert.notEqual(pinned.blood, mode.blood);
    const rules = readFileSync(file(ignore), "utf8");
    put("_shared/new-package/source.blood");
    assert.deepEqual(keys(), pinned);
    put(ignore, rules.replace("!workspace.blood", "!workspace.blood\n!_shared/new-package"));
    const added = keys();
    put("_shared/new-package/source.blood", "changed");
    assert.notEqual(keys().blood, added.blood);
    put(ignore, "*\n!_shared/*\n");
    assert.throws(keys);
});
