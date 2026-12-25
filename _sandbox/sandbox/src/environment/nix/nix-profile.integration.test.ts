import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createNixProvisionReader, declaredNixPackages, NIX_PROFILE_BIN, nixProfileItems, nixProfileState, nixProvided, turnPathWithNix, withNixProfile } from "./nix-profile.js";

// Where the sandbox's Nix profile sits among a shell's dirs, what of the runtime-install ledger it answers, and the row the
// Environment card shows for it.

const IMAGE = "/opt/sandbox/heavy-shims:/usr/local/cargo/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin";

describe("the Nix profile on PATH", () => {
    it("goes after Intentic's own dirs and before Debian's", () => {
        expect(withNixProfile(IMAGE)).toBe(
            `/opt/sandbox/heavy-shims:/usr/local/cargo/bin:/usr/local/sbin:/usr/local/bin:${NIX_PROFILE_BIN}:/nix/var/nix/profiles/intentic-nix/bin:/usr/sbin:/usr/bin:/sbin:/bin`,
        );
    });

    it("is moved there from the end, where the daemon's own PATH keeps it, and is never listed twice", () => {
        const moved = withNixProfile(`${IMAGE}:${NIX_PROFILE_BIN}:/nix/var/nix/profiles/intentic-nix/bin`);
        expect(moved).toBe(withNixProfile(IMAGE));
        expect(withNixProfile(moved)).toBe(moved);
        expect(moved.split(":").filter((dir) => dir === NIX_PROFILE_BIN)).toHaveLength(1);
    });

    it("goes last on a PATH with no Debian dir, and a turn's PATH is left alone while there is no /nix", async () => {
        expect(withNixProfile("/a:/b")).toBe(`/a:/b:${NIX_PROFILE_BIN}:/nix/var/nix/profiles/intentic-nix/bin`);
        expect(await turnPathWithNix(IMAGE, false)).toBe(IMAGE);
        expect(await turnPathWithNix(IMAGE, true)).toBe(withNixProfile(IMAGE));
    });
});

describe("a runtime install the profile already answers", () => {
    let root = "";
    const bin = (dir: string, name: string): void => {
        mkdirSync(join(root, dir), { recursive: true });
        writeFileSync(join(root, dir, name), "#!/bin/sh\n");
    };
    beforeEach(() => {
        root = mkdtempSync(join(tmpdir(), "nix-provided-"));
    });
    afterEach(() => rmSync(root, { recursive: true, force: true }));

    it("is a command the profile has, or one installed with a cargo only the profile has", async () => {
        bin("profile", "rg");
        bin("profile", "cargo");
        const image = [join(root, "image")];
        expect(await nixProvided({ kind: "apt", tool: "rg" }, join(root, "profile"), image)).toBe(true);
        expect(await nixProvided({ kind: "cargo", tool: "cargo-ndk" }, join(root, "profile"), image)).toBe(true);
        // apt is the image's own, whatever the profile carries.
        expect(await nixProvided({ kind: "apt", tool: "ffmpeg" }, join(root, "profile"), image)).toBe(false);
    });

    it("is not one whose installer the image has as well, where an overlay step would find it", async () => {
        bin("profile", "cargo");
        bin("image", "cargo");
        expect(await nixProvided({ kind: "cargo", tool: "cargo-ndk" }, join(root, "profile"), [join(root, "image")])).toBe(false);
        expect(await nixProvided({ kind: "cargo", tool: "cargo-ndk" }, join(root, "none"), [])).toBe(false);
    });

    it("createNixProvisionReader agrees with nixProvided across profile commands, installers and missing profiles", async () => {
        bin("profile", "rg");
        bin("profile", "cargo");
        bin("profile", "pip");
        bin("image", "pip");
        const image = [join(root, "image")];
        const reader = await createNixProvisionReader(join(root, "profile"), image);
        const missing = await createNixProvisionReader(join(root, "none"), image);
        for (const entry of [
            { kind: "apt", tool: "rg" },
            { kind: "cargo", tool: "cargo-ndk" },
            { kind: "pip", tool: "ruff" },
            { kind: "apt", tool: "ffmpeg" },
        ] as const) {
            expect(await reader(entry)).toBe(await nixProvided(entry, join(root, "profile"), image));
            expect(await missing(entry)).toBe(false);
        }
    });
});

describe("the profile's row on the Environment card", () => {
    let root = "";
    beforeEach(() => {
        root = mkdtempSync(join(tmpdir(), "nix-item-"));
    });
    afterEach(() => rmSync(root, { recursive: true, force: true }));

    it("names the generation, its commands and what packages.nix declared, and offers no overlay Remove", async () => {
        const generation = join(root, "store-gen");
        mkdirSync(join(generation, "bin"), { recursive: true });
        mkdirSync(join(generation, "share/intentic-environment"), { recursive: true });
        writeFileSync(join(generation, "bin/rg"), "");
        writeFileSync(join(generation, "bin/jq"), "");
        writeFileSync(
            join(generation, "share/intentic-environment/packages.nix"),
            "{ pkgs }:\nwith pkgs; [\n  # intentic:packages:begin\n  ripgrep\n  jq # json\n  # intentic:packages:end\n  (python3.withPackages (p: [ p.requests ]))\n]\n",
        );
        symlinkSync(generation, join(root, "intentic-3-link"));
        symlinkSync("intentic-3-link", join(root, "intentic"));
        const [item, ...more] = await nixProfileItems(join(root, "intentic"));
        expect(more).toHaveLength(0);
        expect(item).toMatchObject({ id: "nix:profile", origin: "custom", originLabel: "environment nix, generation 3", state: "active" });
        expect(item?.tools).toEqual([{ name: "jq" }, { name: "rg" }]);
        expect(item?.detail).toContain("ripgrep, jq");
        expect(item?.block).toBeUndefined();
    });

    it("tells GET /environment the generation, which draws the card on a sandbox with no overlay", async () => {
        expect(await nixProfileState(join(root, "intentic"))).toBeUndefined();
        mkdirSync(join(root, "store-gen"));
        symlinkSync(join(root, "store-gen"), join(root, "intentic-12-link"));
        symlinkSync("intentic-12-link", join(root, "intentic"));
        expect(await nixProfileState(join(root, "intentic"))).toEqual({ generation: 12 });
    });

    it("is absent while there is no profile, and a list without its markers declares nothing", async () => {
        expect(await nixProfileItems(join(root, "intentic"))).toEqual([]);
        expect(declaredNixPackages("with pkgs; [ ripgrep ]")).toEqual([]);
    });
});
