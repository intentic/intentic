import { readFileSync } from "node:fs";
import { join } from "node:path";
import { repoRoot } from "@intentic/constants/node";
import {
    blockCommands,
    blockProse,
    blockTools,
    purposeOf,
    renderBlocks,
    splitBlocks,
    uniqueBlocks,
    withoutRepeats,
} from "./overlay-blocks.js";

const CURSOR = readFileSync(join(repoRoot(import.meta.url), "_sandbox/sandbox/image-packs/cursor.Dockerfile"), "utf8");

// The real shape of a custom-section block, wrapped and continued exactly as the daemon writes one.
const FFMPEG = `# ---- ffmpeg ----
# ffmpeg, encoding screen recordings (Playwright records VP8/WebM; its bundled ffmpeg cannot encode H.264,
# so a promo/demo capture can't be handed over as an editable MP4 without this).
RUN apt-get update \\
    && apt-get install -y --no-install-recommends ffmpeg \\
    && rm -rf /var/lib/apt/lists/*`;

const RUST = `# ---- rust-tauri ----
# The desktop app is a Tauri 2 shell, so its whole native half is Rust that nothing in this image can compile.
#
# Three groups, and each is needed for a different reason:
#   • build-essential / pkg-config / libssl-dev: what any crate with a C dependency needs to link at all.
#   • clang / lld: cargo-xwin's cross-link toolchain.
RUN apt-get update \\
    && apt-get install -y --no-install-recommends \\
        build-essential \\
        pkg-config \\
        libssl-dev \\
        patchelf \\
        clang \\
    && rm -rf /var/lib/apt/lists/*
RUN curl -fsSL https://sh.rustup.rs | sh -s -- -y --default-toolchain stable \\
    && rustc --version \\
    && cargo --version`;

// One block per tool: a later one replaces the earlier in its place, so approving a revised draft never appends a copy.
test("splits the custom section by the names agents gave, keeps what came before any marker, and one block per tool", () => {
    const written = `RUN echo unnamed\n\n# ---- zcode ----\nRUN v1\n\n${FFMPEG}\n\n# ---- zcode ----\nRUN v2`;
    expect(splitBlocks(written).map((block) => block.name)).toEqual([``, `zcode`, `ffmpeg`, `zcode`]);
    expect(renderBlocks(uniqueBlocks(splitBlocks(written)))).toBe(`RUN echo unnamed\n\n# ---- zcode ----\nRUN v2\n\n${FFMPEG}`);
});

// Byte for byte unless something repeats, so a sandbox with nothing repeated is not asked to rebuild over spacing.
test("rewrites a custom section only when it names a tool twice", () => {
    const spaced = `${FFMPEG}\n\n\n\n${RUST}`;
    expect(withoutRepeats(spaced)).toBe(spaced);
    expect(withoutRepeats(`${FFMPEG}\n\n${FFMPEG}`)).toBe(FFMPEG);
});

test("unwraps the leading comment into paragraphs and keeps its bullets on their own lines", () => {
    const prose = blockProse(splitBlocks(RUST)[0]?.body ?? ``);
    const [intro, groups] = prose.split(`\n\n`);
    expect(intro).toBe(`The desktop app is a Tauri 2 shell, so its whole native half is Rust that nothing in this image can compile.`);
    expect(groups?.split(`\n`)).toHaveLength(3);
});

test("stops at the first instruction, so comments annotating a command are not read as the explanation", () => {
    expect(blockProse(`# what it is for\nRUN one\n# why this line is odd\nRUN two`)).toBe(`what it is for`);
});

test.each([
    [`the first sentence, its trailing qualification dropped`, `ffmpeg, encoding screen recordings (Playwright records VP8/WebM). More.`, `ffmpeg, encoding screen recordings.`],
    [`past a full stop inside a version`, `Pinned to v1.9.1 so the build is reproducible. The rest is detail.`, `Pinned to v1.9.1 so the build is reproducible.`],
    [`past one in an abbreviation`, `Needed by anything native, e.g. node-pty. More follows.`, `Needed by anything native, e.g. node-pty.`],
    [`a short sentence whole, parenthetical and all`, `Bun (a runtime).`, `Bun (a runtime).`],
    [
        `an over-long one cut back to the clause that makes the claim`,
        `The desktop app (_apps/desktop) is a Tauri 2 shell, so its whole native half is Rust that nothing in this image can compile: there is no cargo, no pkg-config, and no webview headers.`,
        `The desktop app (_apps/desktop) is a Tauri 2 shell.`,
    ],
    [
        `never cut to a label that only restates the row's name`,
        `Postgres client: the workspace runs Postgres in the nested Docker engine (:5440) for _platform, and without psql an agent can only reach it through \`docker exec\`.`,
        `Postgres client: the workspace runs Postgres in the nested Docker engine (:5440) for _platform.`,
    ],
    [`a long one with no clause break whole`, `${`a`.repeat(200)}.`, `${`a`.repeat(200)}.`],
])("the row's line is %s", (_what, prose, purpose) => {
    expect(purposeOf(prose)).toBe(purpose);
});

// A fragment names its own source since the Dockerfile is its only home; the row already provides that via its title
// and group.
test("prose drops the source the row already names, and the directives addressed to the rebuilder", () => {
    const fragment = `# docker capability: this directive grants dockerd the privileges it needs
# (translated to a --privileged run by the allowlisted rebuild executors).
# intentic:runtime --privileged`;
    expect(blockProse(fragment, `docker capability`)).toBe(
        `This directive grants dockerd the privileges it needs (translated to a --privileged run by the allowlisted rebuild executors).`,
    );
    // Nothing is stripped on a hunch: unmatched text is somebody's sentence, kept as-is.
    expect(blockProse(`# WebKitGTK: the webview Tauri draws into on Linux.`, `rust capability`)).toBe(
        `WebKitGTK: the webview Tauri draws into on Linux.`,
    );
});

test("commands are everything below the explanation", () => {
    const commands = blockCommands(splitBlocks(FFMPEG)[0]?.body ?? ``);
    expect(commands.startsWith(`RUN apt-get update`)).toBe(true);
    expect(commands).not.toContain(`encoding screen recordings`);
});

test("a block's commands are what it verifies itself with first, then its packages, across line continuations", () => {
    const { candidates, packages } = blockTools(splitBlocks(RUST)[0] ?? { name: ``, body: `` });
    expect(candidates.slice(0, 2)).toEqual([`rustc`, `cargo`]);
    expect(candidates).toContain(`clang`);
    expect(packages).toEqual([`build-essential`, `pkg-config`, `libssl-dev`, `patchelf`, `clang`]);
});

test("finds a binary installed straight into a bin directory, and a global npm package's command", () => {
    expect(blockTools({ name: `whisper`, body: `RUN install /tmp/build/whisper-cli /usr/local/bin/whisper-cli` }).candidates).toContain(`whisper-cli`);
    expect(blockTools({ name: `codex`, body: `RUN npm install -g @openai/codex@0.147.0` }).candidates).toContain(`codex`);
});

test("a prefix-installed npm module is probed by manifest, not a phantom binary named after the pack", () => {
    const { candidates, modules } = blockTools({ name: `cursor`, body: CURSOR });
    expect(candidates).toEqual([]);
    expect(modules).toEqual([
        {
            name: `@cursor/sdk`,
            manifest: `/opt/cursor-sdk/node_modules/@cursor/sdk/package.json`,
        },
    ]);
});
