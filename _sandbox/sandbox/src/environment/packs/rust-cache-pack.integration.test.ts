import { chmodSync, existsSync, mkdtempSync, openSync, readlinkSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { readPack } from "../../image/packs.js";
import { environmentServices } from "../environment-services.testing.js";
import { nixPackagesPath } from "../nix/nix-profile.js";
import { composedOverlay, customPath } from "../overlay.js";
import { rustCachePackFragments } from "./rust-cache-pack.js";

/* The Rust compiler cache rides the overlay wherever the overlay or the Nix profile brings Rust, and its wrapper shares
   one cache, never one server. */

const RUSTUP = "# Rust, for the desktop app.\nRUN curl -fsSL https://sh.rustup.rs | sh -s -- -y --profile minimal\nENV PATH=/usr/local/cargo/bin:$PATH";

const FFMPEG = "RUN install ffmpeg";

// A sandbox whose custom section holds `custom` and whose Nix declaration lists `nix`, as `environment nix` writes it.
const sandbox = async (custom: string, nix: readonly string[] = []) => {
    const services = environmentServices();
    await services.files.write(customPath(services), custom);
    const attrs = nix.map((attr) => `  ${attr}\n`).join("");
    await services.files.write(nixPackagesPath(services.workspace.root), `{ pkgs }:\nwith pkgs;\n[\n  # intentic:packages:begin\n${attrs}  # intentic:packages:end\n]\n`);
    return services;
};

test("the pack composes before the custom section, so its own cargo steps run with the wrapper set, and alone without one", async () => {
    const pack = (await readPack("rust-cache"))!;
    expect(pack.overlayable).toBe(true);
    const composed = (await composedOverlay(await sandbox(`# ---- rust ----\n${RUSTUP}\n`)))!;
    expect(composed.fragments).toEqual([pack.content]);
    expect(composed.content.indexOf(pack.content)).toBeLessThan(composed.content.indexOf("# ---- rust ----"));
    expect((await composedOverlay(await sandbox("", ["intentic.rust"])))?.fragments).toEqual([pack.content]);
});

test.each<[string, string[], string[], boolean]>([
    ["rustup", [RUSTUP], [], true],
    ["Debian's cargo", ["RUN apt-get install -y cargo"], [], true],
    ["a comment that mentions cargo", [`# so a session can \`cargo check\` the crate\n${FFMPEG}`], [], false],
    // Its ENV would win over the pack's anyway.
    ["a recipe with a wrapper of its own", [RUSTUP, "ENV RUSTC_WRAPPER=/usr/local/bin/rustc-cached"], [], false],
    ["a Nix toolchain", [FFMPEG], ["ripgrep", "intentic.rust"], true],
    ["nixpkgs' own rustc", [], ["pkgs.rustc"], true],
    ["rust-overlay's", [], ["rust-bin.stable.latest.default"], true],
    ["one written as an expression", [], ["(rust-bin.selectLatestNightlyWith (toolchain: toolchain.default))"], true],
    ["the tools beside a Nix toolchain", [], ["rust-analyzer", "cargo-xwin", "cargo-nextest", "intentic.tauri", "rustfmt"], false],
    ["a Nix toolchain under a wrapper of the steps' own", ["ENV RUSTC_WRAPPER=/usr/bin/sccache"], ["intentic.rust"], false],
])("%s: the cache rides along or not", async (_what, steps, nix, rides) => {
    expect((await rustCachePackFragments(await sandbox("", nix), steps)).length > 0).toBe(rides);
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
