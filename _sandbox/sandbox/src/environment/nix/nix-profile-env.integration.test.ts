import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { nixProfileEnv, parseProfileEnv } from "./nix-profile-env.js";

describe("the Nix profile's variables", () => {
    let dir = "";
    beforeEach(() => {
        dir = mkdtempSync(join(tmpdir(), "nix-env-"));
    });
    afterEach(() => rmSync(dir, { recursive: true, force: true }));

    it("reads NAME=value lines and skips anything else", () => {
        expect([...parseProfileEnv("ANDROID_HOME=/nix/store/x-sdk\n# a comment\nlower=no\nNOEQUALS\nANDROID_HOME=/second\n")]).toEqual([
            ["ANDROID_HOME", "/nix/store/x-sdk"],
        ]);
    });

    it("adds only what the inherited environment leaves unset, the first file in name order winning", async () => {
        writeFileSync(join(dir, "b.env"), "ANDROID_HOME=/from-b\nGIO_EXTRA_MODULES=/gio\n");
        writeFileSync(join(dir, "a.env"), "ANDROID_HOME=/from-a\nXDG_DATA_DIRS=/nix-share\n");
        writeFileSync(join(dir, "notes.txt"), "IGNORED=1\n");
        expect(await nixProfileEnv({ XDG_DATA_DIRS: "/usr/share" }, dir)).toEqual({ ANDROID_HOME: "/from-a", GIO_EXTRA_MODULES: "/gio" });
    });

    it("is empty without a profile", async () => {
        expect(await nixProfileEnv({}, join(dir, "missing"))).toEqual({});
        mkdirSync(join(dir, "empty"));
        expect(await nixProfileEnv({}, join(dir, "empty"))).toEqual({});
    });
});
