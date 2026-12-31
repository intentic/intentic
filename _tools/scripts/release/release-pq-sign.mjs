#!/usr/bin/env bun
// pnpm exec bun --conditions=@intentic/src _tools/scripts/release/release-pq-sign.mjs sums <version>
// pnpm exec bun --conditions=@intentic/src _tools/scripts/release/release-pq-sign.mjs desktop <version> <latest.json> [--key <file>]
//
// THE RELEASE'S SECOND, POST-QUANTUM SIGNATURE, made with the seed in RELEASE_PQ_SIGNING_SEED (base64url, 128 bytes; release-pq-keygen.mjs makes
// it). The formats, and what each signs, are the agents' own module's (_devices/machine/src/release/release-pq-signature.ts):
// - `sums` writes SHA256SUMS.slh.sig beside the SHA256SUMS release-checksums.mjs just wrote and signed, so the sums never
//   list it, and checks it with that module against the committed key (release-pq-key.ts) the way every agent will.
// - `desktop` adds `pqSignature` to each platform of latest.json, over the installer beside it, which a new desktop app
//   checks after the download (src-tauri/src/update/pq.rs) and an installed one ignores. `--key` names the key file its
//   seed must be of in place of the committed key: the updater drill's own (release-pq-keygen.mjs --out).
// Without the seed it says so and signs nothing, so a release goes on as before; in CI that is refused once a key is
// committed, since agents built with the key check what the release carries. Bun, because the crypto suites are
// TypeScript importing each other by `.js` names, which Node does not map back. SLH-DSA takes seconds per signature.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { repoRoot } from "../../constants/src/node.mjs";

/** The release workflow's secret holding the post-quantum release key's seed. */
export const SEED_ENV = "RELEASE_PQ_SIGNING_SEED";
/** The release asset, written after SHA256SUMS; release-checksums.mjs leaves it out of the sums. */
export const PQ_SUMS = "SHA256SUMS.slh.sig";
const SEED_BYTES = 128;
const SUITE = "hsig-root/1";
const SUMS_DIR = "_editor/desktop-app/dist-bin";
const KEY_MODULE = "_devices/machine/src/release/release-pq-key.ts";
const SIGNATURE_MODULE = "_devices/machine/src/release/release-pq-signature.ts";
const CRYPTO = "_shared/sandbox-contract/src/protocol/crypto/index.ts";

/** The seed from the secret's base64url (`name`: which one). Throws, without echoing it, on anything that is not 128 bytes of base64url. */
export const parseSeed = (text, name = SEED_ENV) => {
    const trimmed = text.trim();
    if (!/^[A-Za-z0-9_-]+$/u.test(trimmed)) {
        throw new Error(`${name} is not base64url`);
    }
    const bytes = Buffer.from(trimmed, "base64url");
    if (bytes.length !== SEED_BYTES) {
        throw new Error(`${name} is ${bytes.length} bytes, not the ${SEED_BYTES} of an ${SUITE} seed`);
    }
    return new Uint8Array(bytes);
};

const parts = (version) => {
    const match = /^(\d+)\.(\d+)\.(\d+)$/u.exec(version);
    return match === null ? undefined : match.slice(1).map(Number);
};

/** Whether release `version` comes before `from` (both x.y.z). A version that does not read as one is not before. */
export const before = (version, from) => {
    const [a, b] = [parts(version), parts(from)];
    if (a === undefined || b === undefined) {
        return false;
    }
    const at = a.findIndex((part, index) => part !== b[index]);
    return at !== -1 && a[at] < b[at];
};

/**
 * What a run does: `sign`; `skip`, with the line it logs, when there is no seed and nothing requires one; or `refuse`,
 * with why, in CI once a post-quantum key is committed, since the release would then ship without what agents built
 * with that key check (and, from the cut-over on, require).
 */
export const plan = ({ seed, publicKey, requiredFrom, version, ci }) => {
    if (seed) {
        return { action: "sign" };
    }
    if (publicKey !== null && ci) {
        const required = requiredFrom !== null && !before(version, requiredFrom);
        return {
            action: "refuse",
            why: `${SEED_ENV} is not set, but a post-quantum release key is committed (${KEY_MODULE})${required ? ` and every release from v${requiredFrom} on must carry its signature` : ""}: add the secret, or this release ships without the signature agents check.`,
        };
    }
    return {
        action: "skip",
        line: `${SEED_ENV} not set: no post-quantum signature for v${version} (agents and the desktop app check none until a key is committed)`,
    };
};

/** The committed post-quantum key and cut-over, read from the agents' module (it imports nothing, so Node and Bun read it as it is). */
export const committedKey = async (root) => {
    const { PQ_SIGNED_SUMS_FROM, RELEASE_PQ_PUBLIC_KEY } = await import(pathToFileURL(join(root, KEY_MODULE)).href);
    return { publicKey: RELEASE_PQ_PUBLIC_KEY, requiredFrom: PQ_SIGNED_SUMS_FROM, file: KEY_MODULE };
};

/** The key in a file release-pq-keygen.mjs --out wrote. Throws on one that holds none: what it signs could not be held to it. */
export const keyInFile = (file) => {
    const { publicKey, requiredFrom } = JSON.parse(readFileSync(file, "utf8"));
    if (typeof publicKey !== "string") {
        throw new Error(`${file} holds no post-quantum key`);
    }
    return { publicKey, requiredFrom, file };
};

/** The file an installer's latest.json entry downloads, staged beside latest.json under the URL's last segment. */
export const installerOf = (latestPath, url) => join(dirname(latestPath), decodeURIComponent(basename(new URL(url).pathname)));

const sha256 = (path) => createHash("sha256").update(readFileSync(path)).digest("hex");
const base64url = (bytes) => Buffer.from(bytes).toString("base64url");

// Written beside and renamed, so a half-written file is never the one uploaded.
const writeWhole = (path, text) => {
    writeFileSync(`${path}.tmp`, text);
    renameSync(`${path}.tmp`, path);
};

// The key pair, refused when it is not the key in `file`, the committed one: a release signed by another would be refused
// by every agent.
const keysOf = async (root, seed, { publicKey, file }) => {
    const crypto = await import(pathToFileURL(join(root, CRYPTO)).href);
    const agents = await import(pathToFileURL(join(root, SIGNATURE_MODULE)).href);
    const keys = crypto.hsigKeyPairFromSeed(SUITE, seed);
    const own = base64url(crypto.hsigPublicToBytes(keys.public));
    if (publicKey !== null && own !== publicKey) {
        throw new Error(
            `${SEED_ENV} is not the seed of the post-quantum key in ${file}: the release would carry a signature nothing built with that key accepts`,
        );
    }
    return { crypto, agents, keys, publicKey: own, keyId: agents.pqKeyId(crypto.hsigPublicToBytes(keys.public)) };
};

const signSums = async (root, version, seed, committed) => {
    const file = join(root, SUMS_DIR, "SHA256SUMS");
    const { crypto, agents, keys, publicKey, keyId } = await keysOf(root, seed, committed);
    const sums = readFileSync(file);
    const sig = crypto.hsigSign(agents.RELEASE_SUMS_DOMAIN, agents.releaseSumsMessage(version, sums), keys);
    const text = `${JSON.stringify({ suite: SUITE, domain: agents.RELEASE_SUMS_DOMAIN, keyId, version, sig: base64url(crypto.hsigSigToBytes(sig)) })}\n`;
    writeWhole(join(root, SUMS_DIR, PQ_SUMS), text);
    // The agents' own check, so what passes here is what passes on every machine.
    agents.verifyPqSignedSums(sums, text, publicKey, version);
    const against = committed.publicKey === null ? "its own key (none is committed yet, so no agent checks it)" : "the committed key";
    console.log(`==> ${PQ_SUMS}: signed for ${version} by post-quantum key ${keyId}, and verified against ${against}`);
};

const signDesktop = async (root, version, latestPath, seed, held) => {
    const manifest = JSON.parse(readFileSync(latestPath, "utf8"));
    if (manifest.version !== version) {
        throw new Error(`${latestPath} is for ${manifest.version}, not ${version}`);
    }
    const { crypto, agents, keys, publicKey, keyId } = await keysOf(root, seed, held);
    const key = crypto.hsigPublicFromBytes(SUITE, Buffer.from(publicKey, "base64url"));
    for (const [platform, entry] of Object.entries(manifest.platforms)) {
        const installer = installerOf(latestPath, entry.url);
        if (!existsSync(installer)) {
            throw new Error(`latest.json's ${platform} downloads ${entry.url}, and no ${basename(installer)} is staged beside it to sign`);
        }
        const message = agents.desktopUpdateMessage(version, platform, sha256(installer));
        const sig = crypto.hsigSign(agents.DESKTOP_UPDATE_DOMAIN, message, keys);
        if (!crypto.hsigVerify(SUITE, agents.DESKTOP_UPDATE_DOMAIN, message, sig, key)) {
            throw new Error(`the post-quantum signature just made for ${platform} does not verify`);
        }
        entry.pqSignature = { suite: SUITE, keyId, sig: base64url(crypto.hsigSigToBytes(sig)) };
        console.log(`==> latest.json ${platform}: post-quantum signature over ${basename(installer)} by key ${keyId}`);
    }
    writeWhole(latestPath, `${JSON.stringify(manifest, null, 4)}\n`);
};

const main = async () => {
    const [mode, version, latestPath, flag, keyFile] = process.argv.slice(2);
    const reads =
        mode === "sums" ? latestPath === undefined : mode === "desktop" && latestPath && (flag === undefined || (flag === "--key" && keyFile));
    if (!reads || !/^\d+\.\d+\.\d+$/u.test(version ?? "")) {
        console.error("usage: release-pq-sign.mjs sums <version> | desktop <version> <latest.json> [--key <file>]");
        process.exit(2);
    }
    const root = repoRoot(import.meta.url);
    const held = keyFile === undefined ? await committedKey(root) : keyInFile(keyFile);
    const secret = process.env[SEED_ENV] ?? "";
    const decided = plan({ seed: secret.trim() !== "", ...held, version, ci: process.env.GITHUB_ACTIONS === "true" });
    if (mode === "sums") {
        // An earlier run's signature is over other sums: never left beside these.
        rmSync(join(root, SUMS_DIR, PQ_SUMS), { force: true });
    }
    if (decided.action === "refuse") {
        console.error(`error: ${decided.why}`);
        process.exit(1);
    }
    if (decided.action === "skip") {
        console.log(`==> ${decided.line}`);
        return;
    }
    const seed = parseSeed(secret);
    await (mode === "sums" ? signSums(root, version, seed, held) : signDesktop(root, version, latestPath, seed, held));
};

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
    await main();
}
