// Intentic's own flake (../nix in this package, /opt/sandbox/nix in the image) as the `intentic` input of the workspace's
// declaration (environment-nix.mjs FLAKE): the packages nixpkgs lacks or lags (`intentic.codex`, `intentic.rust`,
// `intentic.tauri`, …) and the nixpkgs they were built and cached against. The README's "The Intentic flake" has the
// design. Taken by path, so it is the running image's release with no download, and relocked before every switch, so a
// sandbox's flake.lock follows its image.

import { createHash } from "node:crypto";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// Beside this file in the package; in the image this file is copied alone into /usr/local/bin, and the flake rides the
// sandbox package's tree at /opt/sandbox/nix instead (measured: a ../nix from /usr/local/bin named no flake at all).
const BESIDE = fileURLToPath(new URL("../nix", import.meta.url));
const OWN_FLAKE = existsSync(join(BESIDE, "flake.nix")) ? BESIDE : "/opt/sandbox/nix";
export const INTENTIC_FLAKE = process.env.INTENTIC_NIX_FLAKE ?? OWN_FLAKE;

// A declaration that names the input; one someone took it out of is theirs, and is never relocked.
const INTENTIC_INPUT = /^\s*inputs\.intentic\.url\s*=/m;

// The prototype's flake.nix (2026-12-09), written before the intentic input existed. Replaced by the current template
// while it is byte for byte what the prototype wrote; once someone edited it, it is theirs and stays as it is.
const FLAKE_V1_SHA256 = "01b686be53498f7756185a2a4c41fa6c2738b8918fc866164a86262501a134f9";

export const upgradeFlake = (dir, flake) => {
    const path = join(dir, "flake.nix");
    if (existsSync(path) && createHash("sha256").update(readFileSync(path)).digest("hex") === FLAKE_V1_SHA256) {
        writeFileSync(path, flake);
    }
};

// The intentic input relocked to the running image's copy: a no-op while the image is the one the lock names, and after
// an update the switch that builds this release's packages and the nixpkgs they follow. `nix` runs one nix command and
// answers { code, tail }.
export const followImage = async (dir, nix) =>
    INTENTIC_INPUT.test(readFileSync(join(dir, "flake.nix"), "utf8"))
        ? nix(["flake", "update", "intentic", "--flake", `path:${dir}`])
        : { code: 0, tail: "" };

// Runs a switch, and puts flake.lock back as it was when the switch did not succeed: a failed build changes nothing in
// the declaration, the lock included.
export const keepingLock = async (dir, attempt) => {
    const lock = join(dir, "flake.lock");
    const before = existsSync(lock) ? readFileSync(lock) : undefined;
    const result = await attempt();
    if (!result.ok) {
        if (before === undefined) {
            rmSync(lock, { force: true });
        } else {
            writeFileSync(lock, before);
        }
    }
    return result;
};

// Intentic's public binary cache, as nix.conf lines to add after cache.nixos.org's, or nothing while ../nix/cache.json
// names none: Nix refuses a substitute it has no trusted key for, so a url without its key would only cost lookups. At
// priority 50, after cache.nixos.org's 40: the cache holds whole closures (nix/scripts/push-cache.sh), and a path both
// serve comes from nixpkgs' own, so Intentic's serves only what that one lacks. Nix would otherwise ask it first.
export const intenticCacheConf = (flake = OWN_FLAKE) => {
    let cache;
    try {
        cache = JSON.parse(readFileSync(join(flake, "cache.json"), "utf8"));
    } catch {
        // allow(silent-catch): an image without the file, or one that cannot be read, has no cache to name.
        return "";
    }
    const url = String(cache?.url ?? "");
    const key = String(cache?.publicKey ?? "");
    return /^https:\/\/[^\s?]+$/.test(url) && /^\S+:[A-Za-z0-9+/]+={0,2}$/.test(key)
        ? `extra-substituters = ${url}?priority=50\nextra-trusted-public-keys = ${key}\n`
        : "";
};
