import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { nixDeclarationHash } from "./nix-declaration.js";
import { createNixProvisionReader, declaredNixPackages, nixProfileItems, nixProfileProvenance, nixProfileState, turnPathWithNix } from "./nix-profile.js";

// Where the sandbox's Nix profile sits among a shell's dirs, which runtime installs it answers, and its row on the card.

const NIX = "/nix/var/nix/profiles/intentic/bin:/nix/var/nix/profiles/intentic-nix/bin";
let root = "";
const put = (path: string, text = ""): void => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
};
beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "nix-profile-"));
});

test.each([
    ["after Intentic's own dirs and before Debian's", "/opt/shims:/usr/local/bin:/usr/bin:/bin", `/opt/shims:/usr/local/bin:${NIX}:/usr/bin:/bin`],
    ["moved there from the end, where the daemon's own PATH keeps it", `/usr/local/bin:/usr/bin:${NIX}`, `/usr/local/bin:${NIX}:/usr/bin`],
    ["last with no Debian dir", "/a:/b", `/a:/b:${NIX}`],
])("on a turn's PATH the profile goes %s", async (_where, path, turn) => {
    expect(await turnPathWithNix(path, true)).toBe(turn);
    expect(await turnPathWithNix(turn, true)).toBe(turn);
    expect(await turnPathWithNix(path, false)).toBe(path);
});

test("it answers a command it has, and an install made with a program only it has, which an overlay step would not find", async () => {
    for (const path of ["profile/rg", "profile/cargo", "profile/pip", "image/pip"]) {
        put(path);
    }
    const provided = await createNixProvisionReader(join(root, "profile"), [join(root, "image")]);
    expect(await provided({ kind: "apt", tool: "rg" })).toBe(true);
    expect(await provided({ kind: "cargo", tool: "cargo-ndk" })).toBe(true);
    // The image has pip too, and apt is its own whatever the profile carries.
    expect(await provided({ kind: "pip", tool: "ruff" })).toBe(false);
    expect(await provided({ kind: "apt", tool: "ffmpeg" })).toBe(false);
    const missing = await createNixProvisionReader(join(root, "none"), []);
    expect(await missing({ kind: "cargo", tool: "cargo-ndk" })).toBe(false);
});

test("its row names the generation, its commands and what packages.nix declared, and there is none without a profile", async () => {
    const profile = join(root, "intentic");
    expect(await nixProfileItems(profile)).toEqual([]);
    expect(await nixProfileState(profile)).toBeUndefined();
    put("intentic-12-link/bin/rg");
    put("intentic-12-link/bin/jq");
    put(
        "intentic-12-link/share/intentic-environment/packages.nix",
        "{ pkgs }:\nwith pkgs; [\n  # intentic:packages:begin\n  ripgrep\n  jq # json\n  # intentic:packages:end\n  (python3.withPackages (p: [ p.requests ]))\n]\n",
    );
    symlinkSync("intentic-12-link", profile);
    expect(await nixProfileState(profile)).toEqual({ generation: 12 });
    const [item] = await nixProfileItems(profile);
    expect(item).toMatchObject({ id: "nix:profile", originLabel: "environment nix, generation 12", tools: [{ name: "jq" }, { name: "rg" }] });
    expect(item?.detail).toContain("ripgrep, jq.");
    // No overlay block to take out: `environment nix remove` is how.
    expect(item?.block).toBeUndefined();
    expect(declaredNixPackages("with pkgs; [ ripgrep ]")).toEqual([]);
});

test("reads provenance from a verified sidecar and falls back to symlinked carried files while ignoring env.d, flake.lock and keep-in-image.json", async () => {
    const profile = join(root, "intentic");
    expect(await nixProfileProvenance(profile)).toBeUndefined();

    const pkgText = "{ pkgs }: [ (pkgs.writeShellScriptBin \"only\" \"v1\") ]\n";
    put("store/def/packages.nix", pkgText);
    put("intentic-3-link/share/intentic-environment/env.d/android.env", "ANDROID_HOME=/nix/store/x\n");
    put("intentic-3-link/share/intentic-environment/flake.lock", "{}");
    put("intentic-3-link/share/intentic-environment/keep-in-image.json", "{}");
    symlinkSync(join(root, "store/def/packages.nix"), join(root, "intentic-3-link/share/intentic-environment/packages.nix"));
    symlinkSync("intentic-3-link", profile);

    const carriedHash = nixDeclarationHash([{ path: "packages.nix", bytesBase64: Buffer.from(pkgText).toString("base64") }]);
    expect(await nixProfileProvenance(profile)).toEqual({ packages: [], declarationHash: carriedHash });

    const sidecarPath = join(root, "intentic-3-declaration.json");
    const sidecarHash = nixDeclarationHash([
        { path: "packages.nix", bytesBase64: Buffer.from(pkgText).toString("base64") },
        { path: "flake.nix", bytesBase64: Buffer.from("{ }").toString("base64") },
    ]);
    // Mismatched storePath or corrupt JSON falls back to carried files.
    writeFileSync(sidecarPath, JSON.stringify({ version: 1, storePath: "/nix/store/other", hash: sidecarHash }));
    expect(await nixProfileProvenance(profile)).toEqual({ packages: [], declarationHash: carriedHash });
    writeFileSync(sidecarPath, "{not-json");
    expect(await nixProfileProvenance(profile)).toEqual({ packages: [], declarationHash: carriedHash });

    // Matching storePath returns the sidecar's hash and optional sourceHash.
    const sourceHash = nixDeclarationHash([{ path: "packages.nix", bytesBase64: Buffer.from(pkgText).toString("base64") }]);
    writeFileSync(sidecarPath, JSON.stringify({ version: 1, storePath: realpathSync(profile), hash: sidecarHash, sourceHash }));
    expect(await nixProfileProvenance(profile)).toEqual({ packages: [], declarationHash: sidecarHash, sourceHash });
});
