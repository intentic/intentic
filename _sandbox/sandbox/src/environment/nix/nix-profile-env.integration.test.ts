import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { nixProfileEnv } from "./nix-profile-env.js";

test("the profile's variables fill only what a turn inherits unset, the first file in name order winning; none without a profile", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nix-env-"));
    writeFileSync(join(dir, "b.env"), "ANDROID_HOME=/from-b\nGIO_EXTRA_MODULES=/gio\n");
    writeFileSync(join(dir, "a.env"), "ANDROID_HOME=/from-a\n# a comment\nlower=no\nNOEQUALS\nANDROID_HOME=/second\nXDG_DATA_DIRS=/nix-share\n");
    writeFileSync(join(dir, "notes.txt"), "IGNORED=1\n");
    expect(await nixProfileEnv({ XDG_DATA_DIRS: "/usr/share" }, dir)).toEqual({ ANDROID_HOME: "/from-a", GIO_EXTRA_MODULES: "/gio" });
    expect(await nixProfileEnv({}, join(dir, "missing"))).toEqual({});
});
