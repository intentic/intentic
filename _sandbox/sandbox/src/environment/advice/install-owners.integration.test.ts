import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { STATE_DIR } from "@intentic/constants";
import { findInstallOwners } from "./install-owners.js";

const tree = (files: Record<string, string>): string => {
    const root = mkdtempSync(join(tmpdir(), "install-owners-"));
    for (const [path, content] of Object.entries(files)) {
        mkdirSync(dirname(join(root, path)), { recursive: true });
        writeFileSync(join(root, path), content);
    }
    return root;
};

// The tools `root`'s files install, each with the file named for it.
const owned = async (root: string, tools: readonly string[]): Promise<Record<string, string>> =>
    Object.fromEntries(((await findInstallOwners(root, tools)) ?? []).map((owner) => [owner.tool, `${owner.path}${owner.image ? " (image)" : ""}`]));

test("an install command's arguments count, in scripts before Dockerfiles; a comment, a use or a longer name does not", async () => {
    const root = tree({
        "a/Dockerfile": "FROM rust:1\nRUN cargo install --locked cargo-xwin \\\n    cargo-zigbuild \\\n && cargo xwin --version\n",
        "z/build-ic.sh": "command -v cargo-zigbuild >/dev/null || cargo install --locked cargo-zigbuild\n",
        "setup.sh": [
            "# cargo install cargo-ndk once, by hand",
            "cargo ndk --release && cargo install --locked cargo-ndk-extra",
            "echo nasm && make install",
            "rustup target add x86_64-unknown-linux-musl aarch64-unknown-linux-musl",
            "apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends meson ninja-build",
            "npm install -g @opencode/cli@1.2.3",
        ].join("\n"),
    });
    const tools = ["cargo-xwin", "cargo-zigbuild", "cargo-ndk", "nasm", "aarch64-unknown-linux-musl", "ninja-build", "@opencode/cli"];
    expect(await owned(root, tools)).toEqual({
        "cargo-xwin": "a/Dockerfile (image)",
        "cargo-zigbuild": "z/build-ic.sh",
        "aarch64-unknown-linux-musl": "setup.sh",
        "ninja-build": "setup.sh",
        "@opencode/cli": "setup.sh",
    });
});

test("the sandbox's own drafts, dependencies and prose are left out, and a walk that could not run is not nothing found", async () => {
    const root = tree({
        // An auto-draft names its own tool; counting it would make every draft its own owner.
        [`${STATE_DIR}/config/environment.d/nasm.Dockerfile`]: "RUN apt-get install -y nasm\n",
        "node_modules/pkg/install.sh": "apt-get install -y valgrind\n",
        "docs/setup.md": "apt-get install -y poppler-utils\n",
    });
    expect(await owned(root, ["nasm", "valgrind", "poppler-utils"])).toEqual({});
    expect(await findInstallOwners(root, ["nasm"], join(root, "no-such-rg"))).toBeUndefined();
});
