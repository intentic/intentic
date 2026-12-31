import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";

function prepare(t, failure = "") {
    const dir = mkdtempSync(join(tmpdir(), "image-trees-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const write = (path, body = "") => {
        mkdirSync(join(dir, dirname(path)), { recursive: true });
        writeFileSync(join(dir, path), body, { mode: 0o755 });
    };
    const image = "_tools/scripts/image";
    const script = `${image}/prepare-image-trees.sh`;
    write("pnpm-workspace.yaml");
    write(".image-out/.speech-models-complete");
    write(".image-out/.speech-vad-complete");
    write(`${image}/payload.mjs`, 'if (process.argv[2] === "trees") console.log("@intentic/sandbox:sandbox");');
    write(`${image}/bundle-daemon.mjs`);
    cpSync(join(import.meta.dirname, "prepare-image-trees.sh"), join(dir, script));
    cpSync(join(import.meta.dirname, "../lib"), join(dir, "_tools/scripts/lib"), { recursive: true });

    // The deploy can only finish once both fetches have started. They can only finish after the native build.
    write(
        "_sandbox/speech/scripts/fetch-speech-models.mjs",
        `
        import { existsSync, mkdirSync, writeFileSync } from "node:fs";
        import { setTimeout } from "node:timers/promises";
        const [, , dest, id] = process.argv;
        writeFileSync(id, "");
        const deadline = Date.now() + 5000;
        while (!existsSync("built") && Date.now() < deadline) await setTimeout(10);
        if (!existsSync("built") || process.env.FAIL === id) process.exit(1);
        mkdirSync(dest + "/" + id, {recursive: true});
        writeFileSync(dest + "/" + id + "/model", id);
    `,
    );
    write(
        "pnpm",
        `#!/usr/bin/env bash
        set -eu
        case "$*" in
            *deploy*)
                while [[ $SECONDS -lt 4 && ( ! -e parakeet || ! -e vad ) ]]; do sleep .02; done
                [[ -e parakeet && -e vad ]]
                tree=.image-out/sandbox
                mkdir -p "$tree/dist" "$tree/node_modules/.pnpm/onnxruntime-node@1/node_modules/onnxruntime-node/bin/napi-v1/linux/${process.arch}" ;;
            *build:copy)
                mkdir -p _editor/desktop-app/dist/copy
                touch _editor/desktop-app/dist/copy/copy.html ;;
        esac
    `,
    );
    write(`${image}/prepare-native.sh`, 'mkdir -p "$1/castd/opt/castd" && touch built');
    const result = spawnSync("bash", [script], {
        cwd: dir,
        timeout: 10000,
        encoding: "utf8",
        env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, FAIL: failure },
    });
    assert.equal(result.status, failure ? 1 : 0, result.stderr);
    if (failure) {
        assert.match(result.stderr, /speech model download failed/u);
    }
    return (path) => join(dir, ".image-out/layers", path);
}

test("both speech downloads overlap the build and finish before their layers are staged", (t) => {
    const layer = prepare(t);
    assert.equal(readFileSync(layer("speech-models/opt/speech-models/parakeet/model"), "utf8"), "parakeet");
    assert.equal(readFileSync(layer("speech-vad/opt/speech-models/vad/model"), "utf8"), "vad");
});

for (const model of ["parakeet", "vad"]) {
    test(`a failed ${model} download blocks both layers even with old completion markers`, (t) => {
        const layer = prepare(t, model);
        assert.ok(!existsSync(layer("speech-models")));
        assert.ok(!existsSync(layer("speech-vad")));
    });
}
