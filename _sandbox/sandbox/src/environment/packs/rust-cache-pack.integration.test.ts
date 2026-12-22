import { chmodSync, existsSync, mkdirSync, mkdtempSync, openSync, readlinkSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { DEFAULT_PRIVACY_SHIELD } from "@intentic/sandbox-contract/schemas/privacy";
import { unstubbed } from "@intentic/testing";
import type { Services } from "../../composition.js";
import { readPack } from "../../image/packs.js";
import { readWorkspaceFile } from "../../workspace/files/workspace-files.js";
import { nixPackagesPath } from "../nix/nix-profile.js";
import { composedOverlay, customPath } from "../overlay.js";
import { rustCachePackFragments, rustCacheWanted } from "./rust-cache-pack.js";

/* The Rust compiler cache rides the overlay wherever the overlay or the Nix profile brings Rust, and its wrapper shares
   one cache, never one server. */

// No base image bakes any pack here, whatever machine runs the suite.
process.env["INTENTIC_PACK_STAMPS_DIR"] = mkdtempSync(join(tmpdir(), "rust-cache-stamps-"));

const RUSTUP = "# Rust, for the desktop app.\nRUN curl -fsSL https://sh.rustup.rs | sh -s -- -y --profile minimal\nENV PATH=/usr/local/cargo/bin:$PATH";

test("steps that install Rust want the cache; comments, other tools and a recipe's own wrapper do not", () => {
    expect(rustCacheWanted([RUSTUP])).toBe(true);
    expect(rustCacheWanted(["RUN apt-get install -y cargo"])).toBe(true);
    expect(rustCacheWanted(["# so a session can `cargo check` the crate\nRUN apt-get install -y ffmpeg"])).toBe(false);
    expect(rustCacheWanted([])).toBe(false);
    // The sandboxes that already carry their own (shinobi's recipe), whose ENV would win over the pack's anyway.
    expect(rustCacheWanted([RUSTUP, "ENV RUSTC_WRAPPER=/usr/local/bin/rustc-cached"])).toBe(false);
});

test("a Nix-declared Rust toolchain wants the cache; the tools beside one do not", () => {
    for (const attr of ["intentic.rust", "intentic#rust", "rustc", "pkgs.cargo", "rustup", "rust-bin.stable.latest.default", "fenix.stable.toolchain"]) {
        expect([attr, rustCacheWanted([], [attr])]).toEqual([attr, true]);
    }
    expect(rustCacheWanted([], ["(rust-bin.selectLatestNightlyWith (toolchain: toolchain.default))"])).toBe(true);
    for (const attr of ["rust-analyzer", "cargo-xwin", "cargo-ndk", "cargo-nextest", "intentic.tauri", "rustfmt", "ripgrep"]) {
        expect([attr, rustCacheWanted([], [attr])]).toEqual([attr, false]);
    }
    // A step's own wrapper still wins over a Nix rustc.
    expect(rustCacheWanted(["ENV RUSTC_WRAPPER=/usr/bin/sccache"], ["intentic.rust"])).toBe(false);
});

const services = (custom: string, nixPackages?: readonly string[]): Services => {
    const root = mkdtempSync(join(tmpdir(), "rust-cache-"));
    const files = unstubbed<Services["files"]>("files", { read: readWorkspaceFile });
    const stub: Services = unstubbed<Services>("services", {
        config: unstubbed<Services["config"]>("config", {
            sandbox: unstubbed<Services["config"]["sandbox"]>("sandbox", { vm: false, baseImage: "", image: "", baseDigest: "", environmentHash: "" }),
        }),
        workspace: unstubbed<Services["workspace"]>("workspace", { root }),
        files,
        logger: unstubbed<Services["logger"]>("logger", { warn: () => undefined }),
        capabilities: unstubbed<Services["capabilities"]>("capabilities", { list: async () => [] }),
        environmentSources: unstubbed<Services["environmentSources"]>("environmentSources", {
            workspaceExtensionFragments: async () => [],
            providerPackFragments: async () => [],
        }),
        privacyShield: unstubbed<Services["privacyShield"]>("privacyShield", { policy: async () => ({ ...DEFAULT_PRIVACY_SHIELD }) }),
    });
    mkdirSync(dirname(customPath(stub)), { recursive: true });
    writeFileSync(customPath(stub), custom);
    if (nixPackages !== undefined) {
        // As `environment nix` writes it: one attribute per line between the markers.
        mkdirSync(dirname(nixPackagesPath(root)), { recursive: true });
        writeFileSync(
            nixPackagesPath(root),
            `{ pkgs }:\nwith pkgs;\n[\n  # intentic:packages:begin\n${nixPackages.map((attr) => `  ${attr}\n`).join("")}  # intentic:packages:end\n]\n`,
        );
    }
    return stub;
};

test("wanted, the pack's fragment comes back; otherwise nothing", async () => {
    const pack = (await readPack("rust-cache"))!;
    expect(pack.overlayable).toBe(true);
    expect(await rustCachePackFragments(services(""), [RUSTUP])).toEqual([pack.content]);
    expect(await rustCachePackFragments(services(""), ["RUN true"])).toEqual([]);
});

test("a custom section that installs Rust composes the pack before it, so its own cargo steps run with the wrapper set", async () => {
    const pack = (await readPack("rust-cache"))!;
    const composed = (await composedOverlay(services(`# ---- rust ----\n${RUSTUP}\n`)))!;
    expect(composed.fragments).toEqual([pack.content]);
    expect(composed.content.indexOf(pack.content)).toBeLessThan(composed.content.indexOf("# ---- rust ----"));
    expect((await composedOverlay(services("# ---- ffmpeg ----\nRUN install ffmpeg\n")))!.fragments).toEqual([]);
});

// A workspace that moved its Rust to `environment nix add intentic.rust` and took the rustup block out of its overlay.
test("a Rust toolchain in the Nix declaration composes the pack though no overlay step mentions Rust", async () => {
    const pack = (await readPack("rust-cache"))!;
    const ffmpeg = "# ---- ffmpeg ----\nRUN install ffmpeg\n";
    const composed = (await composedOverlay(services(ffmpeg, ["ripgrep", "intentic.rust"])))!;
    expect(composed.fragments).toEqual([pack.content]);
    expect(composed.content.indexOf(pack.content)).toBeLessThan(composed.content.indexOf("# ---- ffmpeg ----"));
    // With no custom section at all, the pack alone is the overlay.
    expect((await composedOverlay(services("", ["intentic.rust"])))?.fragments).toEqual([pack.content]);
    // A tool beside a toolchain is not one.
    expect((await composedOverlay(services(ffmpeg, ["cargo-xwin"])))!.fragments).toEqual([]);
    // A step that sets its own wrapper keeps it, over a Nix rustc too.
    expect((await composedOverlay(services(`${ffmpeg}ENV RUSTC_WRAPPER=/usr/bin/sccache\n`, ["intentic.rust"])))!.fragments).toEqual([]);
});

// The wrapper exactly as the pack writes it: the single-quoted lines of its printf, one per line of the script.
const wrapperScript = async (): Promise<string> => {
    const content = (await readPack("rust-cache"))!.content;
    const printf = content.slice(content.indexOf("printf '%s\\n'") + "printf '%s\\n'".length, content.indexOf("> /usr/local/bin/rustc-cached"));
    const lines = [...printf.matchAll(/'([^']*)'/gu)].map((match) => match[1]);
    const path = join(mkdtempSync(join(tmpdir(), "rustc-cached-")), "rustc-cached");
    writeFileSync(path, `${lines.join("\n")}\n`);
    chmodSync(path, 0o755);
    return path;
};

// A stand-in sccache that says how it was reached: the socket it was told to use and which of the queue's lock fds
// (7 and 8 the gate, 9 the slot) came with it.
const stubSccache = (): string => {
    const dir = mkdtempSync(join(tmpdir(), "sccache-stub-"));
    writeFileSync(
        join(dir, "sccache"),
        '#!/bin/sh\nlocks=\nfor fd in 7 8 9; do [ -e /proc/self/fd/$fd ] && locks="$locks$fd"; done\necho "sccache uds=$SCCACHE_SERVER_UDS locks=${locks:-none} args=$*"\n',
    );
    chmodSync(join(dir, "sccache"), 0o755);
    return dir;
};

// The wrapper run as Cargo runs it (`$RUSTC_WRAPPER rustc …`, here `echo plain`), by its own first line, holding fds 7, 8
// and 9 as a queued build under the gate does.
const wrap = (wrapper: string, env: Record<string, string>, command: readonly string[] = ["echo", "plain"]): string => {
    const locks = mkdtempSync(join(tmpdir(), "queue-"));
    const [turnstile, running, slot] = ["turnstile", "running", "slot.0"].map((name) => openSync(join(locks, name), "w"));
    const run = spawnSync(wrapper, [...command], {
        env: { PATH: "/usr/bin:/bin", ...env },
        stdio: ["ignore", "pipe", "pipe", "ignore", "ignore", "ignore", "ignore", turnstile, running, slot],
        encoding: "utf8",
    });
    return run.stdout.trim();
};

test("the wrapper shares one cache on the volume through a server of this mount namespace's own, without the queue's locks", async () => {
    const wrapper = await wrapperScript();
    const stub = stubSccache();
    const cache = join(mkdtempSync(join(tmpdir(), "history-")), "cache", "sccache");
    const namespace = readlinkSync("/proc/self/ns/mnt").replace(/\D/gu, "");
    expect(wrap(wrapper, { PATH: `${stub}:/usr/bin:/bin`, SCCACHE_DIR: cache })).toBe(`sccache uds=/tmp/sccache-${namespace}.sock locks=none args=echo plain`);
    expect(existsSync(cache)).toBe(true);
});

test("the wrapper is plain rustc without sccache, without a cache dir, or where the cache's volume is absent", async () => {
    const wrapper = await wrapperScript();
    const stub = { PATH: `${stubSccache()}:/usr/bin:/bin` };
    expect(wrap(wrapper, { SCCACHE_DIR: join(mkdtempSync(join(tmpdir(), "history-")), "sccache") })).toBe("plain");
    expect(wrap(wrapper, { ...stub, SCCACHE_DIR: "" })).toBe("plain");
    // An image build: no /history yet, and a cache made in the layer would only grow the image.
    const unmounted = `/no-volume-${process.pid}/cache/sccache`;
    expect(wrap(wrapper, { ...stub, SCCACHE_DIR: unmounted })).toBe("plain");
    expect(existsSync(unmounted)).toBe(false);
    // A cache path that cannot be a directory (a fenced turn's hidden volume reads the same way).
    const file = join(mkdtempSync(join(tmpdir(), "history-")), "sccache");
    writeFileSync(file, "");
    expect(wrap(wrapper, { ...stub, SCCACHE_DIR: file })).toBe("plain");
});

// Cargo names an integration test's binary in a variable spelled like the binary, hyphen included, and `env!` reads it as
// the test compiles: a shell that drops what is no identifier of its own (dash) left netd's integration tests uncompilable.
test("the wrapper hands every variable on as it got it, those no shell could name included", async () => {
    const wrapper = await wrapperScript();
    const through = mkdtempSync(join(tmpdir(), "sccache-through-"));
    writeFileSync(join(through, "sccache"), '#!/bin/bash -p\nexec "$@"\n');
    chmodSync(join(through, "sccache"), 0o755);
    const cache = join(mkdtempSync(join(tmpdir(), "history-")), "cache", "sccache");
    const given = { "CARGO_BIN_EXE_intentic-netd": "/target/debug/intentic-netd", "a.b": "two words", BASH_ENV: "/nonexistent", CARGO_PKG_NAME: "netd" };
    for (const env of [{ PATH: `${through}:/usr/bin:/bin`, SCCACHE_DIR: cache }, { SCCACHE_DIR: "" }]) {
        const got = wrap(wrapper, { ...env, ...given }, ["env"]).split("\n");
        expect(got).toEqual(expect.arrayContaining(Object.entries(given).map(([name, value]) => `${name}=${value}`)));
    }
});

// The cc crate compiles a build script's C and C++ through RUSTC_WRAPPER only when the wrapper's file is named like a
// cache it knows (cc 1.11's VALID_WRAPPERS): the pack names the same wrapper through a link called sccache, off the PATH.
test("the wrapper is reached through a link the cc crate recognises, so a bundled C++ library is cached too", async () => {
    const content = (await readPack("rust-cache"))!.content;
    const wrapper = /ENV RUSTC_WRAPPER=(\S+)/u.exec(content)?.[1] ?? "";
    expect(basename(wrapper)).toBe("sccache");
    expect(wrapper.startsWith("/usr/local/bin/")).toBe(false);
    expect(content).toContain(`ln -sf /usr/local/bin/rustc-cached ${wrapper}`);
});
