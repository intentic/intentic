import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { blockEnv, blockPathDirs, coverageOf, migratableBlocks, parseKept, staysInImage, uncoveredOf } from "./nix-coverage.js";

// What a hand-written block gives the container against what the Nix profile gives: the evidence `environment retire`
// is held to, read off folders of the suite's own (a profile, dpkg's lists, the image's bin dirs, a block's PATH dir).

const APT = (packages: string): string =>
    `RUN --mount=type=cache,target=/var/cache/apt,sharing=locked \\\n    --mount=type=cache,target=/var/lib/apt/lists,sharing=locked \\\n    apt-get update && apt-get install -y --no-install-recommends ${packages}`;

const RUST = `# ---- rust ----
# Rust, with rustup under /usr/local.
ENV RUSTUP_HOME=/usr/local/rustup CARGO_HOME=/usr/local/cargo
ENV PATH="CARGO_BIN:\${PATH}"
RUN curl -fsSL https://sh.rustup.rs | sh -s -- -y && rustc --version`;

const FD = `# ---- fd ----
# fd, which Debian ships as fdfind.
${APT("fd-find")} \\
    && ln -sf /usr/bin/fdfind /usr/local/bin/fd`;

const BUNDLE = `# ---- desktop-bundle ----
# The bundler's inputs; the Docker engine is mentioned here only in prose.
${APT("xdg-utils file")}`;

describe("what a block's ENV lines say", () => {
    it("reads both spellings, quoted values, and the PATH directories a block adds", () => {
        const env = blockEnv(`ENV A=1 B="two words" C='x'\nENV LEGACY a value\nENV PATH="/opt/flutter/bin:/usr/local/bin:\${PATH}"`);
        expect(Object.fromEntries(env)).toEqual({
            A: "1",
            B: "two words",
            C: "x",
            LEGACY: "a value",
            PATH: "/opt/flutter/bin:/usr/local/bin:${PATH}",
        });
        expect(blockPathDirs(env)).toEqual(["/opt/flutter/bin"]);
    });
});

describe("a block that reads as the image's alone", () => {
    it("is told by its instructions, never by its prose", () => {
        expect(staysInImage(`# ---- cuda ----\nRUN apt-get install -y nvidia-cuda-toolkit`)).toMatch(/GPU/);
        expect(staysInImage(`RUN curl -fsSL https://x/vendor.deb -o /tmp/v.deb && dpkg -i /tmp/v.deb`)).toMatch(/\.deb/);
        expect(staysInImage(`# intentic:app apt gimp\n# gimp, installed by name.\nRUN apt-get install -y gimp`)).toMatch(/installed by name/);
        expect(staysInImage(BUNDLE.split("\n").slice(1).join("\n"))).toBeUndefined();
    });

    it("is left out of the blocks the card offers to move, as is one an agent recorded as staying", () => {
        const custom = [RUST, FD, `# ---- cuda ----\nRUN apt-get install -y nvidia-cuda-toolkit`, BUNDLE].join("\n\n");
        expect(migratableBlocks(custom, {})).toEqual(["rust", "fd", "desktop-bundle"]);
        expect(migratableBlocks(custom, parseKept(`{"fd": "pinned"}`))).toEqual(["rust", "desktop-bundle"]);
        expect(parseKept("not json")).toEqual({});
        expect(parseKept(`{"fd": 3}`)).toEqual({});
    });
});

describe("what a block gives against the profile", () => {
    let root = "";
    const exe = (dir: string, name: string): void => {
        mkdirSync(join(root, dir), { recursive: true });
        writeFileSync(join(root, dir, name), "#!/bin/sh\n");
        chmodSync(join(root, dir, name), 0o755);
    };
    beforeEach(() => {
        root = mkdtempSync(join(tmpdir(), "nix-coverage-"));
        // The profile: generation 4, built from intentic.rust and fd, with the Android SDK's variable.
        const generation = join(root, "profiles", "intentic-4-link");
        mkdirSync(join(generation, "share/intentic-environment/env.d"), { recursive: true });
        writeFileSync(
            join(generation, "share/intentic-environment/packages.nix"),
            "{ pkgs }:\nwith pkgs; [\n  # intentic:packages:begin\n  intentic.rust\n  fd\n  # intentic:packages:end\n]\n",
        );
        writeFileSync(join(generation, "share/intentic-environment/env.d/android-sdk.env"), "ANDROID_HOME=/nix/store/x-androidsdk\n");
        symlinkSync("intentic-4-link", join(root, "profiles", "intentic"));
        for (const name of ["cargo", "rustc", "fd"]) {
            exe("profiles/intentic-4-link/bin", name);
        }
        // What the image and the overlay put in the container.
        // sqlite3 sits in the block's own directory and the image's both, as the Android SDK's platform-tools does.
        for (const name of ["cargo", "rustc", "rustup", "sqlite3"]) {
            exe("cargo-bin", name);
        }
        for (const name of ["fdfind", "file", "xdg-mime", "sqlite3"]) {
            exe("usr-bin", name);
        }
        exe("usr-local-bin", "fd");
        mkdirSync(join(root, "dpkg"));
        writeFileSync(join(root, "dpkg", "fd-find.list"), "/.\n/usr\n/usr/bin\n/usr/bin/fdfind\n/usr/share/doc/fd-find\n");
        writeFileSync(join(root, "dpkg", "xdg-utils.list"), "/usr/bin/xdg-mime\n");
        writeFileSync(join(root, "dpkg", "file.list"), "/usr/bin/file\n");
    });
    afterEach(() => rmSync(root, { recursive: true, force: true }));

    const read = async (custom: string, kept: Record<string, string> = {}) =>
        coverageOf({
            custom: custom.replaceAll("CARGO_BIN", join(root, "cargo-bin")),
            kept,
            // The base image installs `file` itself, so the bundle block taking it away takes nothing away; a path its
            // comments name is no install.
            base: `# rustup would go in /usr/local/bin/rustup, were it baked.\n${APT("file curl")}`,
            profile: join(root, "profiles", "intentic"),
            dpkgInfo: join(root, "dpkg"),
            imageDirs: [join(root, "usr-local-bin"), join(root, "usr-bin")],
        });

    it("names every command and variable a block gives, where it runs from now, and which the profile gives too", async () => {
        const coverage = await read([RUST, FD, BUNDLE].join("\n\n"));
        expect(coverage.profile).toEqual({ generation: 4, packages: ["intentic.rust", "fd"] });
        const [rust, fd, bundle] = coverage.blocks;
        expect(rust).toEqual({
            block: "rust",
            commands: [
                { name: "cargo", nix: true, at: join(root, "cargo-bin") },
                { name: "rustc", nix: true, at: join(root, "cargo-bin") },
                { name: "rustup", nix: false, at: join(root, "cargo-bin") },
            ],
            variables: [
                { name: "RUSTUP_HOME", nix: false },
                { name: "CARGO_HOME", nix: false },
            ],
        });
        // The link the block made, and the name dpkg says its package installs.
        expect(fd?.commands).toEqual([
            { name: "fd", nix: true, at: join(root, "usr-local-bin") },
            { name: "fdfind", nix: false, at: join(root, "usr-bin") },
        ]);
        expect(uncoveredOf(rust!)).toEqual(["rustup", "RUSTUP_HOME", "CARGO_HOME"]);
        // `file` is the base image's too, so only xdg-mime would go with the block.
        expect(bundle?.commands).toEqual([{ name: "xdg-mime", nix: false, at: join(root, "usr-bin") }]);
    });

    it("says why a block stays, and reads no profile where there is none", async () => {
        const kept = await read(FD, { fd: "scripts here call fdfind" });
        expect(kept.blocks[0]).toMatchObject({ block: "fd", stays: "scripts here call fdfind", kept: true });
        rmSync(join(root, "profiles"), { recursive: true });
        const none = await read(FD);
        expect(none.profile).toBeUndefined();
        expect(none.blocks[0]?.commands.every((command) => !command.nix)).toBe(true);
    });
});
