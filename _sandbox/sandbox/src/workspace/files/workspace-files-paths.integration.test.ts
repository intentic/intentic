import { realpath } from "node:fs/promises";
import { join } from "node:path";
import { STATE_DIR } from "@intentic/constants";
import { diskTree } from "../disk-tree.testing.js";
import { resolveRealWithin, resolveWithin, resolveWorkspacePath } from "./workspace-files-paths.js";

test.each([
    ["nested/file.ts", "/work/intent/nested/file.ts"],
    ["nested/../deploy.config.ts", "/work/intent/deploy.config.ts"],
    ["", undefined],
    [".", undefined],
    ["../intent-other/secret", undefined],
    ["../../etc/passwd", undefined],
    ["/etc/passwd", undefined],
])("resolveWithin(%p) is %p: a path under the root, never the root itself or one outside", (path, resolved) => {
    expect(resolveWithin("/work/intent", path)).toBe(resolved);
});

// The real-path guard every write and copy out of the workspace goes through, against real directories and real
// symlinks: a lexical check passes all of these, and what lands on disk is the claim.
test("a path is judged by where its links really lead: the control plane, outside, or elsewhere inside", async () => {
    const root = await diskTree({
        [`${STATE_DIR}/secrets/auth/x.json`]: "{}",
        "docs/": "",
        "notes/k": { link: `../${STATE_DIR}/secrets/auth` },
        "notes/out": { link: await diskTree({}) },
        "notes/docs": { link: "../docs" },
    });
    const kindOf = async (path: string) => (await resolveWorkspacePath(root, path)).kind;
    expect([await kindOf(`${STATE_DIR}/secrets/auth/x.json`), await kindOf("notes/k/x.json")]).toEqual(["controlPlane", "controlPlane"]);
    // Also for a file not written yet: it resolves through the linked folder that does exist.
    expect(await kindOf("notes/k/new.json")).toBe("controlPlane");
    expect([await kindOf("notes/out/new.txt"), await kindOf("../etc/passwd")]).toEqual(["outside", "outside"]);
    // Inside, the spelled path is kept beside where the link lands.
    expect(await resolveWorkspacePath(root, "notes/docs/a.md")).toEqual({
        kind: "inside",
        path: join(root, "notes/docs/a.md"),
        real: join(await realpath(root), "docs/a.md"),
        realRel: "docs/a.md",
    });

    const notes = join(root, "notes");
    // Followed, the link lands outside `notes`; as an entry it is a name inside it, and removing it takes only the link.
    expect(await resolveRealWithin(notes, "out")).toBeUndefined();
    expect((await resolveRealWithin(notes, "out", { entry: true }))?.realRel).toBe("out");
    // A linked folder on the way still carries the entry out, whichever way it is asked.
    expect(await resolveRealWithin(notes, "out/file.txt", { entry: true })).toBeUndefined();
});
