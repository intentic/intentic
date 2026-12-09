import type { Services } from "../../composition.js";
import { packFragment } from "../../image/packs.js";
import { declaredNixPackages, nixPackagesPath } from "../nix/nix-profile.js";

// THE RUST COMPILER CACHE RIDES WITH RUST (2026-11-17, the shinobi-society audit). Every conversation builds in a checkout
// of its own, so without a shared compiler cache each first build compiled every dependency again; the environment skill
// asked each Rust recipe to carry sccache lines, and the recipe it taught shared one sccache server across mount
// namespaces, which builds into whichever checkout started it. The rust-cache pack (image-packs/rust-cache.Dockerfile)
// is composed instead, before the custom section, wherever the sandbox has a Rust toolchain: one the overlay installs,
// or one the Nix profile's declaration lists (2026-12: a workspace that moved its Rust to `environment nix add
// intentic.rust` and took the rustup block out of its overlay lost the cache otherwise; the wrapper runs a Nix rustc the
// same way). The recipe needs no cache lines, and the pack's next revision reaches every Rust sandbox with its next
// image. A recipe that sets its own RUSTC_WRAPPER keeps it: its ENV would override the pack's anyway, and installing
// sccache twice buys nothing.

// A step that installs or puts on PATH a Rust toolchain: rustup, Debian's cargo or rustc, a CARGO_HOME's bin directory.
const RUST_TOOLCHAIN = /\b(rustup|cargo|rustc)\b/u;
const OWN_WRAPPER = /\bRUSTC_WRAPPER\b/u;
// A declared Nix attribute that is a Rust toolchain: Intentic's (rust-overlay's, rustup-shaped), nixpkgs' rustc, cargo or
// rustup, rust-overlay's `rust-bin.…` and fenix's. Not the tools beside one: rust-analyzer, cargo-xwin, cargo-nextest.
const NIX_RUST_TOOLCHAIN = /^(?:intentic\.rust|rustc|cargo|rustup)$|^(?:rust-bin|fenix)(?:\.|$)/u;

const instructionLines = (steps: readonly string[]): string[] =>
    steps.flatMap((step) => step.split("\n")).filter((line) => !line.trim().startsWith("#"));

// Each attribute a declared line names, spelled as bin/environment-nix.mjs attrOf spells it (`pkgs.x` and `nixpkgs#x` are
// nixpkgs' x, `intentic#x` is `intentic.x`), and a hand-written `(rust-bin.selectLatestNightlyWith …)` by its head.
const nixAttrs = (declared: string): string[] =>
    declared.split(/\s+/u).map((word) =>
        word
            .replace(/^\(+/u, "")
            .replace(/^(?:nixpkgs#|nixpkgs\.|pkgs\.|legacyPackages\.[^.]+\.)/u, "")
            .replace(/^intentic#/u, "intentic."),
    );

// Whether these overlay steps (capability fragments and the custom section) install Rust, or the Nix declaration lists a
// Rust toolchain, without a wrapper of the steps' own; comments do not count, since recipes explain themselves in words
// like "cargo check".
export const rustCacheWanted = (steps: readonly string[], nixPackages: readonly string[] = []): boolean => {
    const lines = instructionLines(steps);
    const rust = lines.some((line) => RUST_TOOLCHAIN.test(line)) || nixPackages.flatMap(nixAttrs).some((attr) => NIX_RUST_TOOLCHAIN.test(attr));
    return rust && !lines.some((line) => OWN_WRAPPER.test(line));
};

// The pack's fragment when the steps or the workspace's Nix declaration want it and the base image does not already bake
// this version of it. Both callers (the overlay's composer and the Environment card) ask here, so they cannot disagree.
export const rustCachePackFragments = async (services: Pick<Services, "files" | "workspace">, steps: readonly string[]): Promise<string[]> => {
    const declaration = (await services.files.read(nixPackagesPath(services.workspace.root))) ?? "";
    if (!rustCacheWanted(steps, declaredNixPackages(declaration))) {
        return [];
    }
    const fragment = await packFragment("rust-cache");
    return fragment === undefined ? [] : [fragment];
};
