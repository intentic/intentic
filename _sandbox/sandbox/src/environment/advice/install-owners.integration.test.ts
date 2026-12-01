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

test("the walk finds scripts and Dockerfiles, and leaves the sandbox's own drafts, dependencies and other files out", async () => {
    const root = tree({
        "app/scripts/build.sh": "command -v cargo-zigbuild || cargo install --locked cargo-zigbuild\n",
        "castd/build.Dockerfile": "RUN apt-get update && apt-get install -y meson\n",
        // An auto-draft names its own tool; counting it would make every draft its own owner.
        [`${STATE_DIR}/config/environment.d/nasm.Dockerfile`]: "RUN apt-get install -y nasm\n",
        "node_modules/pkg/install.sh": "apt-get install -y valgrind\n",
        "docs/setup.md": "apt-get install -y poppler-utils\n",
    });
    const owners = await findInstallOwners(root, ["cargo-zigbuild", "meson", "nasm", "valgrind", "poppler-utils"]);
    expect(owners?.toSorted((left, right) => left.tool.localeCompare(right.tool))).toEqual([
        { tool: "cargo-zigbuild", path: "app/scripts/build.sh", image: false },
        { tool: "meson", path: "castd/build.Dockerfile", image: true },
    ]);
});

test("no tools asks nothing of the walk, and a missing ripgrep answers that nothing is known", async () => {
    const root = tree({ "build.sh": "apt-get install -y jq\n" });
    expect(await findInstallOwners(root, [])).toEqual([]);
    // Not run is not "nothing found": the caller keeps its last look.
    expect(await findInstallOwners(root, ["jq"], join(root, "no-such-rg"))).toBeUndefined();
});
