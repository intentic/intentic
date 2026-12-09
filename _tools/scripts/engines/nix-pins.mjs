// THE INTENTIC NIX FLAKE'S PINS (_sandbox/sandbox/nix): each engine at the version its image pack installs, for a
// sandbox's Nix profile (`environment nix add intentic.codex`). Nix fixes every download to a hash, so the flake's
// pins.json carries the version beside one hash per download. Its version sites join the engine's own in engine-pins.mjs
// and the tools' in tool-pins.mjs, so the engines and tool-pins checks refuse a flake that disagrees with the pack, and
// the bumpers write both. The hashes are derived here with the version, from what upstream serves at that moment, as a
// release engine's sha256 is. An engine whose package has dependencies (Pi, the Cursor SDK) is pinned by an npm lockfile
// in the flake instead, which the bumper re-resolves after moving the version (`relockNpm`).

import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { repoRoot } from "../../constants/src/node.mjs";
import { npmManifest, sha256Of } from "./upstream.mjs";

const root = repoRoot(import.meta.url);

export const NIX_FLAKE = join("_sandbox", "sandbox", "nix");
export const NIX_PINS = join(NIX_FLAKE, "pins.json");
// The folder of an engine pinned by an npm lockfile: package.json names the one package, package-lock.json the rest.
export const nixNpmDir = (id) => join(NIX_FLAKE, "pkgs", "npm", id);

// The systems the flake builds for, and each one's word in an npm platform package's name, a vendor's URL and Meta's
// manifest.
export const NIX_SYSTEMS = ["x86_64-linux", "aarch64-linux"];
const NPM_ARCH = { "x86_64-linux": "x64", "aarch64-linux": "arm64" };
const UNAME = { "x86_64-linux": "x86_64", "aarch64-linux": "aarch64" };
const MUSE_PLATFORM = { "x86_64-linux": "x86_linux", "aarch64-linux": "aarch64_linux" };

// What a site carrying one system's hash in pins.json carries, beside `blessed`; `nix:any` for a download that is the
// same on every system.
export const nixKey = (system) => `nix:${system}`;
export const NIX_ANY = "nix:any";

// The registry's own integrity, which Nix takes as it is (an SRI sha512): the bytes npm itself checks on install.
const npmIntegrity = async (name, version) => {
    const integrity = String((await npmManifest(name, version))?.dist?.integrity ?? "");
    if (!/^sha512-[A-Za-z0-9+/]+={0,2}$/.test(integrity)) {
        throw new Error(`npm has no sha512 integrity for ${name}@${version}`);
    }
    return integrity;
};

const hashed = async (url) => {
    const hash = await sha256Of(url);
    if (hash === undefined) {
        throw new Error(`${url} could not be hashed for the Nix flake's pin`);
    }
    return hash;
};

const perSystem = async (hashOf) => Object.fromEntries(await Promise.all(NIX_SYSTEMS.map(async (system) => [nixKey(system), await hashOf(system)])));

export const grokUrl = (version, system) => `https://x.ai/cli/grok-${version}-linux-${UNAME[system]}.gz`;

// Meta lists each build's sha256 in the version's manifest, the same file the pack checks against.
const museHashes = async (version) => {
    const url = `https://lookaside.facebook.com/lookaside/muse/download/?channel=muse&version=${encodeURIComponent(version)}&file=manifest.json`;
    const response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
    const manifest = response.ok ? await response.json() : undefined;
    return perSystem(async (system) => {
        const checksum = manifest?.artifacts?.[MUSE_PLATFORM[system]]?.checksum;
        if (!/^[0-9a-f]{64}$/.test(checksum ?? "")) {
            throw new Error(`Muse Code ${version}'s manifest lists no sha256 for ${MUSE_PLATFORM[system]}`);
        }
        return checksum;
    });
};

// Each engine's hashes for one version, as the values its pins.json sites carry. The translator has none here: its
// sites carry the release's own sha256 keys, which the bumper records for the pack and engines.json already.
export const NIX_HASHES = {
    codex: (version) => perSystem((system) => npmIntegrity("@openai/codex", `${version}-linux-${NPM_ARCH[system]}`)),
    devin: (version) => perSystem((system) => npmIntegrity("devin", `${version}-linux-${NPM_ARCH[system]}`)),
    opencode: (version) => perSystem((system) => npmIntegrity(`@opencode/cli-linux-${NPM_ARCH[system]}`, version)),
    kimi: async (version) => ({ [NIX_ANY]: await npmIntegrity("@moonshot-ai/kimi-code", version) }),
    "grok-build": (version) => perSystem((system) => hashed(grokUrl(version, system))),
    muse: (version) => museHashes(version),
};

// The values one engine's flake pin derives from its version; empty for an engine the flake pins otherwise. Throws when
// upstream cannot be asked, so a version is never written beside half its hashes.
export const nixHashesFor = async (id, version) => (NIX_HASHES[id] === undefined ? {} : NIX_HASHES[id](version));

// An engine pinned by an npm lockfile, re-resolved after its version moved in package.json: npm writes every
// dependency's resolved URL and integrity, which the flake builds from (nixpkgs' importNpmLock). No install and no
// scripts: only the lockfile is written.
export const relockNpm = (id) => {
    const result = spawnSync("npm", ["install", "--package-lock-only", "--ignore-scripts", "--no-audit", "--no-fund"], {
        cwd: join(root, nixNpmDir(id)),
        encoding: "utf8",
    });
    if (result.status !== 0) {
        throw new Error(`npm could not re-resolve ${nixNpmDir(id)}/package-lock.json: ${(result.stderr || result.error?.message || "").trim()}`);
    }
};
