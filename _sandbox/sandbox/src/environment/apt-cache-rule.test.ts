// The mechanical revision of a block approved before the apt cache rule. The owner is shown it as a replacement for their
// block, so a stray edit anywhere but the cache handling would be approved unread.
import { cacheProblem, withAptCaches } from "./apt-cache-rule.js";

const MOUNTS =
    "RUN --mount=type=cache,target=/var/cache/apt,sharing=locked \\\n    --mount=type=cache,target=/var/lib/apt/lists,sharing=locked \\\n";

it("mounts both caches, drops the lists deletion, and keeps every comment and other instruction exactly as written", () => {
    const rest = `
ENV RUSTUP_HOME=/usr/local/rustup
RUN curl -fsSL https://sh.rustup.rs \\
    | sh -s -- -y --no-modify-path --default-toolchain stable \\
    && rustc --version`;
    const revised = withAptCaches(`# The desktop app's native half.
#   • clang / lld / llvm — cargo-xwin's cross-link toolchain.
RUN apt-get update \\
    && apt-get install -y --no-install-recommends \\
        build-essential \\
        clang \\
    && rm -rf /var/lib/apt/lists/*
${rest}`);
    expect(revised).toBe(`# The desktop app's native half.
#   • clang / lld / llvm — cargo-xwin's cross-link toolchain.
${MOUNTS}    apt-get update \\
    && apt-get install -y --no-install-recommends \\
        build-essential \\
        clang
${rest}`);
    expect(cacheProblem(revised ?? "")).toBeUndefined();
});

it.each([
    [
        "a deletion and an apt-get clean that sit mid-chain on one line",
        "RUN apt-get update && apt-get install -y file && apt-get clean && rm -rf /var/lib/apt/lists/* && file --version",
        `${MOUNTS}    apt-get update && apt-get install -y file && file --version`,
    ],
    [
        "only the mount a RUN is missing",
        "RUN --mount=type=cache,target=/var/cache/apt,sharing=locked \\\n    apt-get update && apt-get install -y gh",
        "RUN --mount=type=cache,target=/var/lib/apt/lists,sharing=locked \\\n    --mount=type=cache,target=/var/cache/apt,sharing=locked \\\n    apt-get update && apt-get install -y gh",
    ],
    ["nothing of a block that keeps the rule", `${MOUNTS}    apt-get update && apt-get install -y gh`, undefined],
    // The lists mount shadows whatever the image held, so an install without its own update could find no package lists.
    ["nothing of an install with no update of its own: that is a person's edit", "RUN apt-get install -y ffmpeg && rm -rf /var/lib/apt/lists/*", undefined],
])("changes %s", (_what, body, revised) => {
    expect(withAptCaches(body)).toBe(revised);
});
