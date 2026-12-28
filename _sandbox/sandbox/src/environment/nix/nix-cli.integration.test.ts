import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { packageRoot } from "@intentic/constants/node";
import { waitFor } from "@intentic/testing/bun";
import { createNixCatchUp } from "./nix-catch-up.js";
import { emptyNixStore, nixDeclaration, nixRestoreLog, nixStore, runEnvironment, stubNix } from "./nix-cli.testing.js";
import { readNixDeclaration } from "./nix-declaration.js";
import { nixProfileProvenance } from "./nix-profile.js";
import { nixDriftLine } from "./nix-runner-gap.js";

// What the command does to the declaration and the profile.

describe("environment nix", () => {
    let root = "";
    const nixDir = (): string => join(root, "workspace/.intentic/config/nix");
    const packages = (): string => readFileSync(nixDeclaration(root), "utf8");
    const profileBin = (name: string): string => join(nixStore(root), "var/nix/profiles/intentic/bin", name);
    const environment = (...args: string[]) => runEnvironment(root, args);
    const nix = (...args: string[]) => runEnvironment(root, ["nix", ...args]);
    // The declaration in a workspace whose store a move left behind.
    const declare = (...attrs: string[]): void => {
        nix("add", ...attrs);
        rmSync(nixStore(root), { recursive: true, force: true });
        emptyNixStore(root);
    };
    // The first bytes of an ELF executable for `machine` (e_machine at offset 18), enough for the store's check.
    const elfHeader = (machine: number): Buffer => {
        const header = Buffer.alloc(64);
        header.writeUInt32BE(0x7f454c46, 0);
        header[4] = 2;
        header[5] = 1;
        header.writeUInt16LE(machine, 18);
        return header;
    };

    beforeEach(() => {
        root = mkdtempSync(join(tmpdir(), "nix-cli-"));
        stubNix(root);
    });
    afterEach(() => rmSync(root, { recursive: true, force: true }));

    it("declares what it adds, builds a generation that has it, and lists it as in the profile", () => {
        expect(nix("add", "ripgrep", "nixpkgs#jq").status).toBe(0);
        expect(packages()).toContain("  # intentic:packages:begin\n  ripgrep\n  jq\n  # intentic:packages:end\n");
        expect(existsSync(profileBin("jq"))).toBe(true);
        expect(readFileSync(join(root, "etc/nix.conf"), "utf8")).toContain("experimental-features = nix-command flakes");
        expect(nix("list").stdout).toMatch(/ripgrep\s+in the profile\n\s+jq\s+in the profile/);
    });

    it("puts the declaration and its lock back as they were when the build fails, and leaves the profile where it was", () => {
        nix("add", "ripgrep");
        const before = packages();
        writeFileSync(join(nixDir(), "flake.lock"), "the lock before\n");
        const failed = nix("add", "broken");
        expect(failed.status).toBe(2);
        expect(failed.stdout).toContain("error: undefined variable 'broken'");
        expect(packages()).toBe(before);
        expect(readFileSync(join(nixDir(), "flake.lock"), "utf8")).toBe("the lock before\n");
        expect(existsSync(join(nixStore(root), "var/nix/profiles/intentic-2-link"))).toBe(false);
    });

    it("refuses what is not a nixpkgs attribute before touching anything", () => {
        const refused = nix("add", "rm -rf /");
        expect(refused.status).toBe(2);
        expect(refused.stdout).toContain("is not a nixpkgs attribute");
        expect(existsSync(nixDir())).toBe(false);
    });

    it("declares Intentic's packages by intentic#name, after relocking the intentic input to the running image; an edited flake.nix stays", () => {
        expect(nix("add", "intentic#codex").status).toBe(0);
        expect(packages()).toContain("  # intentic:packages:begin\n  intentic.codex\n  # intentic:packages:end\n");
        const flake = join(nixDir(), "flake.nix");
        expect(readFileSync(flake, "utf8")).toContain(`inputs.intentic.url = "path:${join(root, "intentic-flake")}";`);
        expect(readFileSync(join(nixStore(root), "flake-calls"), "utf8")).toBe(`flake update intentic --flake path:${nixDir()}\n`);
        writeFileSync(flake, "# mine\n");
        nix("add", "jq");
        expect(readFileSync(flake, "utf8")).toBe("# mine\n");
    });

    it("names the Intentic cache for nix.conf only once cache.json has its url and key, after cache.nixos.org", () => {
        const confFor = (cache: Record<string, string>): string => {
            mkdirSync(join(root, "flake"), { recursive: true });
            writeFileSync(join(root, "flake/cache.json"), JSON.stringify(cache));
            const module = join(packageRoot(import.meta.url), "bin", "environment-nix-intentic.mjs");
            writeFileSync(
                join(root, "conf.mjs"),
                `import { intenticCacheConf } from ${JSON.stringify(module)};\nprocess.stdout.write(intenticCacheConf(${JSON.stringify(join(root, "flake"))}));\n`,
            );
            return spawnSync(process.execPath, [join(root, "conf.mjs")], { encoding: "utf8" }).stdout;
        };
        const key = "nix-cache.intentic.dev-1:8nAqbh7Spedhi9tHzkGM9MHbA9/yCdtojUDdQQodsG4=";
        expect(confFor({ url: "", publicKey: "" })).toBe("");
        expect(confFor({ url: "https://nix-cache.intentic.dev", publicKey: "" })).toBe("");
        expect(confFor({ url: "http://nix-cache.intentic.dev", publicKey: key })).toBe("");
        expect(confFor({ url: "https://nix-cache.intentic.dev", publicKey: key })).toBe(
            `extra-substituters = https://nix-cache.intentic.dev?priority=50\nextra-trusted-public-keys = ${key}\n`,
        );
    });

    it("rebuilds the declared profile into a store that arrived without it, and leaves a store with nothing declared alone", () => {
        expect(nix("restore").stdout).toContain("nothing to rebuild");
        declare("ripgrep", "jq");
        expect(existsSync(profileBin("jq"))).toBe(false);
        const restored = nix("restore");
        expect(restored.status).toBe(0);
        expect(restored.stdout).toContain("The profile is generation 1");
        expect(existsSync(profileBin("ripgrep"))).toBe(true);
        expect(existsSync(profileBin("jq"))).toBe(true);
        expect(nix("restore").stdout).toContain("nothing to rebuild");
    });

    it("rebuilds a profile behind its declaration, including removed packages, custom expressions, same-name changes, and extra files", () => {
        nix("add", "ripgrep");
        const declared = nixDeclaration(root);
        const withRipgrep = packages();
        writeFileSync(declared, withRipgrep.replace(/^(\s*)ripgrep$/m, "$1ripgrep\n$1jq"));
        expect(existsSync(profileBin("jq"))).toBe(false);
        const restored = nix("restore");
        expect(restored.status).toBe(0);
        expect(restored.stdout).toContain("The profile is generation 2");
        expect(existsSync(profileBin("jq"))).toBe(true);
        // Removing a package changes the declaration, so restore rebuilds to match it.
        const jqOnly = withRipgrep.replace(/^(\s*)ripgrep$/m, "$1jq");
        writeFileSync(declared, jqOnly);
        const removed = nix("restore");
        expect(removed.status).toBe(0);
        expect(removed.stdout).toContain("The profile is generation 3");
        expect(existsSync(profileBin("ripgrep"))).toBe(false);
        expect(nix("restore").stdout).toContain("nothing to rebuild");
        // Adding a custom expression without changing marker attrs triggers restore.
        const customV1 = jqOnly.replace(/\]\s*$/, `  (pkgs.writeShellScriptBin "custom-tool" "echo v1")\n]\n`);
        writeFileSync(declared, customV1);
        const builtCustomV1 = nix("restore");
        expect(builtCustomV1.status).toBe(0);
        expect(builtCustomV1.stdout).toContain("The profile is generation 4");
        expect(nix("restore").stdout).toContain("nothing to rebuild");
        // Same-name definition change ("echo v1" -> "echo v2") triggers restore.
        writeFileSync(declared, customV1.replace("echo v1", "echo v2"));
        expect(nix("restore").stdout).toContain("The profile is generation 5");
        // Changing config.nix triggers restore; changing flake.lock alone does not.
        writeFileSync(join(nixDir(), "config.nix"), "{ allowUnfree = true; }\n");
        expect(nix("restore").stdout).toContain("The profile is generation 6");
        writeFileSync(join(nixDir(), "flake.lock"), `{"locked":"different image"}\n`);
        expect(nix("restore").stdout).toContain("nothing to rebuild");
        // Changing a helper file under .intentic/config/nix/ triggers restore.
        mkdirSync(join(nixDir(), "sdk"), { recursive: true });
        writeFileSync(join(nixDir(), "sdk/android.nix"), `{ v = 1; }\n`);
        expect(nix("restore").stdout).toContain("The profile is generation 7");
        expect(nix("restore").stdout).toContain("nothing to rebuild");
        // A markerless custom expression before/without markers triggers restore on every edit.
        writeFileSync(declared, `{ pkgs }: [ (pkgs.writeShellScriptBin "solo" "v1") ]\n`);
        expect(nix("restore").stdout).toContain("The profile is generation 8");
        writeFileSync(declared, `{ pkgs }: [ (pkgs.writeShellScriptBin "solo" "v2") ]\n`);
        expect(nix("restore").stdout).toContain("The profile is generation 9");
        expect(nix("restore").stdout).toContain("nothing to rebuild");
    });

    it("keeps parent and runner in declaration parity end-to-end through restore, provenance, and drift, with no rebuild loop", async () => {
        const runnerRoot = mkdtempSync(join(tmpdir(), "nix-cli-runner-"));
        try {
            stubNix(runnerRoot);
            const parentProfile = join(nixStore(root), "var/nix/profiles/intentic");
            const runnerProfile = join(nixStore(runnerRoot), "var/nix/profiles/intentic");
            const runnerFacts = async () => {
                const prov = await nixProfileProvenance(runnerProfile);
                return { nixPackages: [...(prov?.packages ?? [])], nixDeclarationHash: prov?.declarationHash ?? "" };
            };
            const catchUp = createNixCatchUp({
                workspaceRoot: join(runnerRoot, "workspace"),
                profile: () => nixProfileProvenance(runnerProfile),
                profileBytes: async () => undefined,
                judge: async () => ({ allowed: true }),
                restore: async () => {
                    const ran = runEnvironment(runnerRoot, ["nix", "restore"]);
                    expect(ran.status).toBe(0);
                },
            });

            // Parent builds a declaration with a package and a custom expression.
            expect(nix("add", "ripgrep").status).toBe(0);
            const custom = packages().replace(/\]\s*$/, `  (pkgs.writeShellScriptBin "mytool" "echo v1")\n]\n`);
            writeFileSync(nixDeclaration(root), custom);
            expect(nix("switch").status).toBe(0);
            const parentV1 = await nixProfileProvenance(parentProfile);
            expect(parentV1?.declarationHash).toMatch(/^sha256:[0-9a-f]{64}$/);
            // Bare runner has drift before catch-up.
            expect(nixDriftLine(parentV1, await runnerFacts())?.subject).toBe("Nix profile");

            // First catch-up builds gen 1 on the runner and clears drift.
            const sentV1 = (await readNixDeclaration(join(root, "workspace")))!;
            expect(await catchUp({ files: sentV1 })).toEqual({ state: "building" });
            await waitFor(async () => expect(await catchUp({ files: sentV1 })).toEqual({ state: "current" }), { timeout: 20_000 });
            expect(nixDriftLine(parentV1, await runnerFacts())).toBeUndefined();
            expect(existsSync(join(nixStore(runnerRoot), "var/nix/profiles/intentic-2-link"))).toBe(false);

            // Parent changes same-name definition ("echo v1" -> "echo v2"); drift returns while runner is stale.
            writeFileSync(nixDeclaration(root), custom.replace("echo v1", "echo v2"));
            expect(nix("switch").status).toBe(0);
            const parentV2 = await nixProfileProvenance(parentProfile);
            expect(parentV2?.declarationHash).not.toBe(parentV1?.declarationHash);
            expect(nixDriftLine(parentV2, await runnerFacts())?.detail).toContain("stale Nix profile");

            // Second catch-up rebuilds gen 2 on the runner and clears drift; resend stays current with no gen 3.
            const sentV2 = (await readNixDeclaration(join(root, "workspace")))!;
            expect(await catchUp({ files: sentV2 })).toEqual({ state: "building" });
            await waitFor(async () => expect(await catchUp({ files: sentV2 })).toEqual({ state: "current" }), { timeout: 20_000 });
            expect(nixDriftLine(parentV2, await runnerFacts())).toBeUndefined();
            expect(existsSync(join(nixStore(runnerRoot), "var/nix/profiles/intentic-3-link"))).toBe(false);

            // A bare packages.nix-only declaration sent to a fresh runner does not loop after ensureDefinition scaffolds defaults.
            const bareRunner = mkdtempSync(join(tmpdir(), "nix-cli-bare-"));
            try {
                stubNix(bareRunner);
                const bareProfile = join(nixStore(bareRunner), "var/nix/profiles/intentic");
                const bareCatchUp = createNixCatchUp({
                    workspaceRoot: join(bareRunner, "workspace"),
                    profile: () => nixProfileProvenance(bareProfile),
                    profileBytes: async () => undefined,
                    judge: async () => ({ allowed: true }),
                    restore: async () => {
                        const ran = runEnvironment(bareRunner, ["nix", "restore"]);
                        expect(ran.status).toBe(0);
                    },
                });
                const bareFiles = [{ path: "packages.nix", bytesBase64: Buffer.from(`{ pkgs }: with pkgs; [\n  # intentic:packages:begin\n  ripgrep\n  # intentic:packages:end\n]\n`).toString("base64") }];
                expect(await bareCatchUp({ files: bareFiles })).toEqual({ state: "building" });
                await waitFor(async () => expect(await bareCatchUp({ files: bareFiles })).toEqual({ state: "current" }), { timeout: 20_000 });
                expect(runEnvironment(bareRunner, ["nix", "boot"]).stderr).toBe("");
                expect(existsSync(join(nixStore(bareRunner), "var/nix/profiles/intentic-2-link"))).toBe(false);
            } finally {
                rmSync(bareRunner, { recursive: true, force: true });
            }
        } finally {
            rmSync(runnerRoot, { recursive: true, force: true });
        }
    });

    it("rebuilds at boot in the background, logging it, and starts nothing when the profile is there", async () => {
        declare("ripgrep");
        const booted = nix("boot");
        expect(booted.status).toBe(0);
        expect(booted.stderr).toContain("rebuilding the Nix profile from the workspace's declaration in the background");
        await waitFor(() => expect(existsSync(profileBin("ripgrep"))).toBe(true), { timeout: 20_000 });
        expect(readFileSync(nixRestoreLog(root), "utf8")).toContain("environment nix restore");
        expect(nix("boot").stderr).toBe("");
    });

    // On 2026-12-27 a sandbox's declaration was deleted, and the next command wrote the empty template in its place.
    it.each([
        ["a command that only asks nixpkgs", ["suggest", "ffmpeg"]],
        ["an add", ["add", "fd"]],
        ["a list", ["list"]],
        ["a start", ["boot"]],
    ])("puts a declaration that went missing back from the profile, before %s", (_, command) => {
        nix("add", "ripgrep", "jq");
        const own = packages().replace("  # intentic:packages:end\n", "  # intentic:packages:end\n  (python3.withPackages (p: [ p.requests ]))\n");
        writeFileSync(nixDeclaration(root), own);
        nix("switch");
        for (const name of readdirSync(nixDir())) {
            rmSync(join(nixDir(), name));
        }
        const ran = nix(...command);
        expect(ran.status).toBe(0);
        expect(ran.stderr).toContain("was missing, so it was put back from the profile (generation 2)");
        expect(packages()).toBe(command[0] === "add" ? own.replace("  jq\n", "  jq\n  fd\n") : own);
        expect(nix("switch").status).toBe(0);
        expect(existsSync(profileBin("jq"))).toBe(true);
    });

    it("leaves a declaration that names nothing as it is, though the profile still has packages", () => {
        nix("add", "ripgrep");
        const none = packages().replace("  ripgrep\n", "");
        writeFileSync(nixDeclaration(root), none);
        expect(nix("list").stderr).toBe("");
        expect(packages()).toBe(none);
    });

    it("reads the workspace itself where the main tree's mount point is there and empty, as in the owner's terminal, and the main tree where it is mounted", () => {
        nix("add", "ripgrep");
        const mountPoint = join(root, "intentic-main");
        mkdirSync(mountPoint);
        const outside = { INTENTIC_ENVIRONMENT_ROOT: undefined, INTENTIC_MAIN_TREE: mountPoint, WORKSPACE_ROOT: join(root, "workspace") };
        expect(runEnvironment(root, ["nix", "add", "jq"], outside).status).toBe(0);
        expect(existsSync(profileBin("ripgrep"))).toBe(true);
        expect(packages()).toContain("  ripgrep\n  jq\n");
        expect(readdirSync(mountPoint)).toEqual([]);
        const inTurn = { ...outside, INTENTIC_MAIN_TREE: join(root, "workspace"), WORKSPACE_ROOT: join(root, "checkout") };
        expect(runEnvironment(root, ["nix", "list"], inTurn).stdout).toMatch(/ripgrep\s+in the profile/);
    });

    it("empties a store built for another processor before rebuilding into it, and keeps one built for this one", () => {
        nix("add", "ripgrep");
        const nixBin = join(nixStore(root), "var/nix/profiles/intentic-nix/bin");
        mkdirSync(nixBin, { recursive: true });
        writeFileSync(join(nixBin, "nix"), elfHeader(process.arch === "arm64" ? 183 : 62));
        expect(nix("restore").stdout).toContain("nothing to rebuild");
        const restored = runEnvironment(root, ["nix", "restore"], { INTENTIC_NIX_ARCH: process.arch === "arm64" ? "x64" : "arm64" });
        expect(restored.status).toBe(0);
        expect(restored.stdout).toContain("Emptied the store: it was built for another kind of processor");
        expect(existsSync(nixBin)).toBe(false);
        expect(restored.stdout).toContain("The profile is generation 1");
        expect(existsSync(profileBin("ripgrep"))).toBe(true);
    });

    it("rolls back to the previous generation and puts that generation's declaration back", () => {
        nix("add", "ripgrep");
        nix("add", "jq");
        expect(nix("remove", "ripgrep").stdout).toContain("ripgrep is out of the profile now (generation 3)");
        expect(nix("generations").stdout).toMatch(/1 .* ripgrep\n\s+2 .* ripgrep jq\n\s+3 .*current\s+jq\n/);
        const rolled = nix("rollback");
        expect(rolled.status).toBe(0);
        expect(rolled.stdout).toContain("Rolled back from generation 3 to 2");
        expect(packages()).toContain("  ripgrep\n  jq\n");
        expect(nix("restore").stdout).toContain("nothing to rebuild");
    });

    it("keeps only the current generation when cleaned, frees what the others held, and says what rollback can no longer do", () => {
        expect(nix("clean").stdout).toContain("No generation to keep yet");
        nix("add", "ripgrep");
        nix("add", "jq");
        nix("remove", "ripgrep");
        const cleaned = nix("clean");
        expect(cleaned.stdout).toBe("Generation 3 is the only one kept; 2 store paths deleted, 1.5 GiB freed.\n");
        expect(existsSync(join(nixStore(root), "var/nix/profiles/intentic-1-declaration.json"))).toBe(false);
        expect(existsSync(join(nixStore(root), "var/nix/profiles/intentic-2-declaration.json"))).toBe(false);
        expect(existsSync(join(nixStore(root), "var/nix/profiles/intentic-3-declaration.json"))).toBe(true);
        expect(cleaned.stderr).not.toContain("deleting");
        expect(nix("generations").stdout).not.toMatch(/ripgrep/);
        expect(existsSync(profileBin("jq"))).toBe(true);
        const rolled = nix("rollback");
        expect(rolled.status).not.toBe(0);
        expect(`${rolled.stdout}${rolled.stderr}`).toContain("generation 3 is the only one kept");
        expect(packages()).toContain("  jq\n");
    });

    it("answers a proposal nixpkgs has with the Nix way, filing nothing, and leaves the rest to the overlay", () => {
        const draft = join(root, "ffmpeg.Dockerfile");
        writeFileSync(draft, "RUN apt-get install -y ffmpeg\n");
        const proposed = environment("propose", "ffmpeg", "--file", draft);
        expect(proposed.status).toBe(4);
        expect(proposed.stdout).toContain("nixpkgs has ffmpeg 1.0 (stand-in ffmpeg): `environment nix add ffmpeg`");
        // A container engine is the image's even where nixpkgs has a package of that name; a name nixpkgs lacks is too.
        expect(nix("suggest", "docker").status).toBe(1);
        expect(nix("suggest", "android-studio-for-platform").status).toBe(1);
        // --overlay goes straight to filing the steps (no daemon answers here, so it stops there, with no Nix answer).
        const overlay = environment("propose", "ffmpeg", "--file", draft, "--overlay");
        expect(overlay.stdout).not.toContain("nixpkgs has");
        expect(overlay.status).not.toBe(4);
    });

    it("keeps a name nixpkgs lacks quiet, and says in one line when the check itself fails", () => {
        const draft = join(root, "tool.Dockerfile");
        writeFileSync(draft, "RUN cargo install nix-rust\n");
        const missing = environment("propose", "nix-rust", "--file", draft);
        expect(missing.stdout).not.toContain("nixpkgs has");
        expect(missing.stderr).toBe("");
        const broken = environment("propose", "broken", "--file", draft);
        expect(broken.status).not.toBe(4);
        expect(broken.stderr).toBe(
            "environment: could not check nixpkgs for broken (nixpkgs#broken: error: undefined variable 'broken'); going on to the overlay.\n",
        );
        expect(nix("suggest", "broken").status).toBe(2);
    });

    it("names only the copies a shell would run instead of the profile's: past the heavy wrappers, never a directory", () => {
        const executable = (file: string): void => {
            mkdirSync(join(file, ".."), { recursive: true });
            writeFileSync(file, "#!/bin/sh\n");
            chmodSync(file, 0o755);
        };
        executable(join(root, "heavy-shims/cargo"));
        executable(join(root, "heavy-shims/interpreters/python3"));
        mkdirSync(join(root, "flutter/bin/cache"), { recursive: true });
        executable(join(root, "cargo/bin/rustc"));
        const path = [
            join(root, "heavy-shims/interpreters"),
            join(root, "heavy-shims"),
            join(root, "flutter/bin"),
            join(root, "cargo/bin"),
            join(nixStore(root), "var/nix/profiles/intentic/bin"),
            "/usr/bin",
            "/bin",
        ].join(":");
        const quiet = runEnvironment(root, ["nix", "add", "cargo", "python3", "cache"], { PATH: path });
        expect(quiet.status).toBe(0);
        expect(quiet.stdout).not.toContain("Still found first on PATH");
        const shadowed = runEnvironment(root, ["nix", "add", "rustc"], { PATH: path });
        expect(shadowed.status).toBe(0);
        expect(shadowed.stdout).toContain(`\nStill found first on PATH: ${join(root, "cargo/bin/rustc")}. That name runs the image's copy;`);
    });
});
