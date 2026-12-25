import { chmod } from "node:fs/promises";
import { join } from "node:path";
import { newRepo, sh, tempDir } from "../git.testing.js";
import { repairExecutableBits } from "./exec-bit-repair.js";

// A script committed 100644 under core.fileMode=false stays that way in every checkout cut from it, whatever its disk
// mode in the main tree: nothing stages a file nobody edits.
test("records +x once for a script executable on disk but stored 100644, as a staged change, and leaves the rest", async () => {
    const dir = await newRepo(await tempDir(), { "build.sh": "#!/bin/sh\necho build\n", "data.bin": "no shebang\n" });
    await sh(dir, "config", "core.fileMode", "false");
    await chmod(join(dir, "build.sh"), 0o755);
    // A sync that left a non-script executable is not a script's bit.
    await chmod(join(dir, "data.bin"), 0o755);

    expect(await repairExecutableBits(dir)).toEqual(["build.sh"]);

    expect(await sh(dir, "ls-files", "-s", "--", "build.sh")).toMatch(/^100755 /);
    // Uncommitted: the owner sees it in Changes and commits it with the rest.
    expect(await sh(dir, "status", "--porcelain")).toBe("M  build.sh");

    // Once per repository: an owner who unstages it is not overruled at the next boot.
    await sh(dir, "reset", "-q", "--", "build.sh");
    expect(await repairExecutableBits(dir)).toEqual([]);
    expect(await sh(dir, "status", "--porcelain")).toBe("");
});
