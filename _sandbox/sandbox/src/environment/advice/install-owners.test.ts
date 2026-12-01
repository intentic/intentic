import { ownersIn } from "./install-owners.js";

test("a Dockerfile's continued RUN line names what it installs, and the Dockerfile counts as an image owner", () => {
    const dockerfile = "FROM rust:1\nRUN cargo install --locked cargo-xwin \\\n    cargo-zigbuild \\\n && cargo xwin --version\n";
    expect(ownersIn([{ path: "ci/Dockerfile", content: dockerfile }], ["cargo-xwin", "cargo-zigbuild"])).toEqual([
        { tool: "cargo-xwin", path: "ci/Dockerfile", image: true },
        { tool: "cargo-zigbuild", path: "ci/Dockerfile", image: true },
    ]);
});

test("a script that installs the tool when missing is preferred over a Dockerfile, whatever the order", () => {
    const script = 'if ! command -v cargo-zigbuild >/dev/null; then\n  echo "installing"\n  cargo install --locked cargo-zigbuild\nfi\n';
    const files = [
        { path: "a/Dockerfile", content: "RUN cargo install cargo-zigbuild\n" },
        { path: "z/build-ic.sh", content: script },
    ];
    expect(ownersIn(files, ["cargo-zigbuild"])).toEqual([{ tool: "cargo-zigbuild", path: "z/build-ic.sh", image: false }]);
});

test("only an install command's arguments count: not a comment, not a use, not a longer name", () => {
    const script = [
        "# cargo install cargo-zigbuild once, by hand",
        "cargo zigbuild --release --target x86_64-unknown-linux-musl",
        "cargo install --locked cargo-zigbuild-extra",
        "echo cargo-zigbuild && make install",
    ].join("\n");
    expect(ownersIn([{ path: "build.sh", content: script }], ["cargo-zigbuild"])).toEqual([]);
});

test("rustup targets, apt batches after an update, and pinned npm globals are read too", () => {
    const script = [
        "rustup target add x86_64-unknown-linux-musl aarch64-unknown-linux-musl",
        "apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends meson ninja-build",
        "npm install -g @opencode/cli@1.2.3",
    ].join("\n");
    const tools = ["aarch64-unknown-linux-musl", "ninja-build", "@opencode/cli", "nasm"];
    expect(ownersIn([{ path: "setup.sh", content: script }], tools).map((owner) => owner.tool)).toEqual([
        "aarch64-unknown-linux-musl",
        "ninja-build",
        "@opencode/cli",
    ]);
});
