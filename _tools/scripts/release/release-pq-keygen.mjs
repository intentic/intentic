#!/usr/bin/env bun
// pnpm exec bun --conditions=@intentic/src _tools/scripts/release/release-pq-keygen.mjs [--from <version>] [--replace]
// pnpm exec bun --conditions=@intentic/src _tools/scripts/release/release-pq-keygen.mjs --out <file> [--from <version>]
//
// MAKES THE RELEASE'S POST-QUANTUM KEY (hsig-root/1: Ed25519 and SLH-DSA-SHA2-256s), once, on the owner's own machine.
// Prints the seed, which goes into the release workflow's RELEASE_PQ_SIGNING_SEED secret and nowhere else, and writes the
// public key where the verifiers read it: the machine agent's release-pq-key.ts and the desktop app's release-pq-key.json
// beside tauri.conf.json. `--from <version>` also sets the cut-over (PQ_SIGNED_SUMS_FROM, `requiredFrom`): the first
// release agents and the desktop app refuse without the signature, normally the next one. The runbook is
// _tools/scripts/README.md ("The post-quantum release key").
//
// A key that is already committed is kept unless --replace: agents built with it refuse a release signed by another from
// its cut-over on, so replacing it is a rotation, not a redo.
//
// `--out` makes a key for a drill instead (verify-desktop-update.sh): written to that file alone, in the desktop app's
// form, with what is committed neither read nor changed.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { repoRoot } from "../../constants/src/node.mjs";

export const KEY_MODULE = "_devices/machine/src/release/release-pq-key.ts";
export const DESKTOP_KEY = "_editor/desktop-app/src-tauri/release-pq-key.json";
const CRYPTO = "_shared/sandbox-contract/src/protocol/crypto/index.ts";
const SIGNATURE_MODULE = "_devices/machine/src/release/release-pq-signature.ts";
const SEED_BYTES = 128;

const literal = (value) => (value === null ? "null" : JSON.stringify(value));

const assign = (source, name, value) => {
    const pattern = new RegExp(`^(export const ${name}: string \\| null = )(null|"[^"]*");$`, "mu");
    if (!pattern.test(source)) {
        throw new Error(
            `${KEY_MODULE} no longer declares \`export const ${name}: string | null = …;\` on one line: update release-pq-keygen.mjs with it`,
        );
    }
    return source.replace(pattern, `$1${literal(value)};`);
};

/** release-pq-key.ts with the key and the cut-over set, everything else (its comments) as it was. */
export const withKey = (source, publicKey, requiredFrom) =>
    assign(assign(source, "RELEASE_PQ_PUBLIC_KEY", publicKey), "PQ_SIGNED_SUMS_FROM", requiredFrom);

/** The key a release-pq-key.ts holds, or null. */
export const keyIn = (source) => /^export const RELEASE_PQ_PUBLIC_KEY: string \| null = "([^"]*)";$/mu.exec(source)?.[1] ?? null;

/** release-pq-key.json, as the desktop app reads it. */
export const desktopKeyJson = (publicKey, requiredFrom) => `${JSON.stringify({ publicKey, requiredFrom }, null, 4)}\n`;

const argument = (args, name) => {
    const at = args.indexOf(name);
    return at === -1 ? undefined : args[at + 1];
};

// A new key: its seed and public half in base64url, and its id.
const makeKey = async (root) => {
    const crypto = await import(pathToFileURL(join(root, CRYPTO)).href);
    const { pqKeyId } = await import(pathToFileURL(join(root, SIGNATURE_MODULE)).href);
    const seed = globalThis.crypto.getRandomValues(new Uint8Array(SEED_BYTES));
    const publicBytes = crypto.hsigPublicToBytes(crypto.hsigKeyPairFromSeed("hsig-root/1", seed).public);
    const base64url = (bytes) => Buffer.from(bytes).toString("base64url");
    return { seed: base64url(seed), publicKey: base64url(publicBytes), keyId: pqKeyId(publicBytes) };
};

const main = async () => {
    const args = process.argv.slice(2);
    const from = argument(args, "--from") ?? null;
    const out = argument(args, "--out");
    if ((from !== null && !/^\d+\.\d+\.\d+$/u.test(from)) || (args.includes("--out") && (!out || out.startsWith("--")))) {
        console.error("usage: release-pq-keygen.mjs [--from <version>] [--replace | --out <file>]");
        process.exit(2);
    }
    const root = repoRoot(import.meta.url);
    if (out !== undefined) {
        const { seed, publicKey, keyId } = await makeKey(root);
        writeFileSync(out, desktopKeyJson(publicKey, from));
        console.error(`Post-quantum key ${keyId} for a drill written to ${out}; its seed follows on stdout.`);
        console.log(seed);
        return;
    }
    const source = readFileSync(join(root, KEY_MODULE), "utf8");
    const existing = keyIn(source);
    if (existing !== null && !args.includes("--replace")) {
        console.error(
            `error: ${KEY_MODULE} already holds a post-quantum release key. Replacing it is a rotation (agents built with it refuse a release signed by another); pass --replace if that is what you mean.`,
        );
        process.exit(1);
    }
    const { seed, publicKey, keyId } = await makeKey(root);
    writeFileSync(join(root, KEY_MODULE), withKey(source, publicKey, from));
    writeFileSync(join(root, DESKTOP_KEY), desktopKeyJson(publicKey, from));
    console.error(`Post-quantum release key ${keyId} written to ${KEY_MODULE} and ${DESKTOP_KEY}${from === null ? "" : `, required from v${from}`}.`);
    console.error("The seed follows on stdout. Store it as the GitHub Actions secret RELEASE_PQ_SIGNING_SEED (Settings → Secrets and");
    console.error("variables → Actions), keep an offline copy, and do not paste it anywhere else: whoever holds it can sign releases.");
    console.log(seed);
};

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
    await main();
}
