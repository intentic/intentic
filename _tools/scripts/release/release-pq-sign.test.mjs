// Pins what the release's post-quantum signing decides before it signs anything (release-pq-sign.mjs), and how the key
// generator writes the key the verifiers read (release-pq-keygen.mjs). Signing itself needs the crypto suites, which this
// job (node --test, no node_modules) does not have: the agents' release-verify.integration.test.ts signs and verifies.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { repoRoot } from "../../constants/src/node.mjs";
import { DESKTOP_KEY, desktopKeyJson, KEY_MODULE, keyIn, withKey } from "./release-pq-keygen.mjs";
import { before, committedKey, installerOf, keyInFile, parseSeed, plan, SEED_ENV } from "./release-pq-sign.mjs";

const root = repoRoot(import.meta.url);

test("reads the seed as 128 bytes of base64url, and never repeats it in a refusal", () => {
    const seed = Buffer.alloc(128, 7).toString("base64url");
    assert.equal(parseSeed(`${seed}\n`).length, 128);
    const short = Buffer.alloc(127, 7).toString("base64url");
    assert.throws(
        () => parseSeed(short),
        (error) => error.message === `${SEED_ENV} is 127 bytes, not the 128 of an hsig-root/1 seed`,
    );
    assert.throws(
        () => parseSeed(`${seed.slice(1)}+`),
        (error) => error.message === `${SEED_ENV} is not base64url`,
    );
});

test("compares release versions by number", () => {
    assert.equal(before("1.399.9", "1.400.0"), true);
    assert.equal(before("1.9.0", "1.10.0"), true);
    assert.equal(before("1.400.0", "1.400.0"), false);
    assert.equal(before("2.0.0", "1.400.0"), false);
    assert.equal(before("main", "1.400.0"), false);
});

test("signs with a seed, skips without one, and refuses in CI only once a key is committed", () => {
    const key = "k".repeat(128);
    assert.deepEqual(plan({ seed: true, publicKey: null, requiredFrom: null, version: "1.400.0", ci: true }), { action: "sign" });
    const skipped = plan({ seed: false, publicKey: null, requiredFrom: null, version: "1.400.0", ci: true });
    assert.equal(skipped.action, "skip");
    assert.match(skipped.line, /RELEASE_PQ_SIGNING_SEED not set: no post-quantum signature for v1\.400\.0/u);
    assert.equal(plan({ seed: false, publicKey: key, requiredFrom: "1.400.0", version: "1.400.0", ci: false }).action, "skip");
    const refused = plan({ seed: false, publicKey: key, requiredFrom: "1.400.0", version: "1.400.0", ci: true });
    assert.equal(refused.action, "refuse");
    assert.match(refused.why, /every release from v1\.400\.0 on must carry its signature/u);
    const early = plan({ seed: false, publicKey: key, requiredFrom: "1.401.0", version: "1.400.0", ci: true });
    assert.equal(early.action, "refuse");
    assert.doesNotMatch(early.why, /must carry/u);
});

test("signs the installer latest.json downloads, staged beside it under the URL's name", () => {
    assert.equal(
        installerOf("/r/dist-bin/latest.json", "https://github.com/intentic/intentic/releases/download/v1.400.0/Intentic-1.400.0-x64-setup.exe"),
        "/r/dist-bin/Intentic-1.400.0-x64-setup.exe",
    );
    assert.equal(installerOf("/r/dist-bin/latest.json", "https://intentic.dev/download/Intentic%201.AppImage"), "/r/dist-bin/Intentic 1.AppImage");
});

test("writes the key and its cut-over into the agents' module and nothing else of it", () => {
    const source = readFileSync(join(root, KEY_MODULE), "utf8");
    const key = "A".repeat(128);
    const written = withKey(source, key, "1.400.0");
    assert.equal(keyIn(written), key);
    assert.match(written, /^export const PQ_SIGNED_SUMS_FROM: string \| null = "1\.400\.0";$/mu);
    assert.equal(withKey(written, keyIn(source), null).replace(/= "[^"]*";/gu, "= null;"), source.replace(/= "[^"]*";/gu, "= null;"));
    assert.throws(() => withKey("export const RELEASE_PQ_PUBLIC_KEY = null;", key, null), /no longer declares/u);
});

// The desktop app's copy is what the generator writes, byte for byte, from what the agents' module holds.
test("the desktop app's key file is the agents' key, as the generator writes it", async () => {
    const { publicKey, requiredFrom } = await committedKey(root);
    assert.equal(readFileSync(join(root, DESKTOP_KEY), "utf8"), desktopKeyJson(publicKey, requiredFrom));
});

// The updater drill signs with a key of its own (verify-desktop-update.sh). A file with none would let any seed sign.
test("a drill's key is read from the file the generator writes for the desktop app, and must be there", (t) => {
    const dir = mkdtempSync(join(tmpdir(), "pq-key-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const file = join(dir, "release-pq-key.json");
    const key = "A".repeat(128);
    writeFileSync(file, desktopKeyJson(key, "9.9.10"));
    assert.deepEqual(keyInFile(file), { publicKey: key, requiredFrom: "9.9.10", file });
    writeFileSync(file, desktopKeyJson(null, null));
    assert.throws(() => keyInFile(file), /holds no post-quantum key/u);
});
