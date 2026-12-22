import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { packageRoot } from "@intentic/constants/node";
import { waitFor } from "@intentic/testing/bun";

// `environment nix` (bin/environment-nix.mjs) against a stand-in for nix: what the command does to the declaration and
// the profile, with no store, no network and no mount. The stand-in builds a "generation" as Nix would lay it out: a
// folder with bin/<attr> per declared attribute and the declaration it was built from, linked as <profile>-<n>-link.

const CLI = join(packageRoot(import.meta.url), "bin", "environment");

// nix build --no-link --print-out-paths --profile <profile> path:<dir>#default, nix-env -p <profile> --rollback and
// --list-generations, enough of each for the command. A declared attribute named `broken` fails the build as Nix would,
// and evaluating it fails too; any other name not in NIX_STUB_PACKAGES is one nixpkgs lacks, in Nix's words for that.
// `nix flake update intentic --flake path:<dir>` writes a lock naming the image, as relocking the intentic input would.
const STUB_NIX = `#!/bin/sh
set -eu
if [ "$1" = eval ]; then
  attr=
  for arg in "$@"; do case "$arg" in nixpkgs#*) attr="\${arg#nixpkgs#}" ;; esac; done
  case " \${NIX_STUB_PACKAGES:-} " in *" $attr "*) printf '{"description":"stand-in %s","version":"1.0"}' "$attr"; exit 0 ;; esac
  if [ "$attr" = broken ]; then
    printf "error:\\n       … while evaluating the attribute 'broken'\\n\\n       error: undefined variable 'broken'\\n" >&2; exit 1
  fi
  echo "error: flake 'flake:nixpkgs' does not provide attribute 'packages.x86_64-linux.$attr', 'legacyPackages.x86_64-linux.$attr' or '$attr'" >&2
  echo "       Did you mean nix-run?" >&2; exit 1
fi
if [ "$1" = flake ]; then
  echo "$*" >> "$NIX_STUB_STORE/../flake-calls"
  echo '{"locked":"the running image"}' > "\${5#path:}/flake.lock"
  exit 0
fi
profile=; dir=
while [ $# -gt 0 ]; do
  case "$1" in
    --profile) profile="$2"; shift ;;
    path:*) dir="\${1#path:}"; dir="\${dir%#default}" ;;
  esac
  shift
done
if grep -q '^ *broken$' "$dir/packages.nix"; then
  echo "error: undefined variable 'broken'" >&2; exit 1
fi
n=1; while [ -e "$profile-$n-link" ]; do n=$((n + 1)); done
out="$NIX_STUB_STORE/gen-$n"
mkdir -p "$out/bin" "$out/share/intentic-environment"
cp "$dir/packages.nix" "$out/share/intentic-environment/packages.nix"
sed -n '/intentic:packages:begin/,/intentic:packages:end/p' "$dir/packages.nix" | grep -v intentic: | while read -r attr; do touch "$out/bin/$attr"; done
ln -s "$out" "$profile-$n-link"
ln -sfn "$(basename "$profile")-$n-link" "$profile"
echo "$out"
`;

const STUB_NIX_ENV = `#!/bin/sh
set -eu
profile="$2"
current=$(readlink "$profile" | sed 's/.*-\\([0-9]*\\)-link$/\\1/')
case "$3" in
  --rollback) ln -sfn "$(basename "$profile")-$((current - 1))-link" "$profile"; echo "switching profile from version $current to $((current - 1))" >&2 ;;
  --list-generations) n=1; while [ -e "$profile-$n-link" ]; do
      if [ "$n" = "$current" ]; then echo "   $n   2026-12-09 01:0$n:00   (current)"; else echo "   $n   2026-12-09 01:0$n:00   "; fi
      n=$((n + 1)); done ;;
  --delete-generations) for link in "$profile"-*-link; do
      [ "$link" = "$profile-$current-link" ] || rm "$link"; done ;;
esac
`;

// `nix-store --gc`: every generation no link names any more goes, in Nix's words for it.
const STUB_NIX_STORE = `#!/bin/sh
set -eu
[ "$1" = --gc ]
n=0
for gen in "$NIX_STUB_STORE"/gen-*; do
  [ -e "$gen" ] || continue
  used=; for link in "$INTENTIC_NIX_ROOT"/var/nix/profiles/*-link; do [ "$(readlink "$link")" = "$gen" ] && used=1; done
  [ -n "$used" ] || { echo "deleting '$gen'"; rm -r "$gen"; n=$((n + 1)); }
done >&2
echo "$n store paths deleted, 1.5 GiB freed"
`;

// The flake.nix the prototype wrote (environment-nix-intentic.mjs FLAKE_V1_SHA256 is its hash).
const PROTOTYPE_FLAKE = `# This sandbox's Nix profile (\`environment nix\`; the environment skill's "Nix" section says when to use it).
# The packages are listed in packages.nix and nixpkgs settings sit in config.nix; flake.lock pins nixpkgs, so every
# switch builds the same versions until \`nix flake update\` in this folder moves the pin.
{
  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-26.11";

  outputs = { self, nixpkgs }:
    let
      profile = system:
        let
          pkgs = import nixpkgs {
            inherit system;
            config = if builtins.pathExists ./config.nix then import ./config.nix else { };
          };
          # The definition this generation is built from, so \`environment nix rollback\` puts it back with the packages.
          carried = pkgs.runCommandLocal "intentic-environment-definition" { } ''
            mkdir -p $out/share/intentic-environment
            cp \${./packages.nix} $out/share/intentic-environment/packages.nix
            \${pkgs.lib.optionalString (builtins.pathExists ./config.nix) "cp \${./config.nix} $out/share/intentic-environment/config.nix"}
            \${pkgs.lib.optionalString (builtins.pathExists ./flake.lock) "cp \${./flake.lock} $out/share/intentic-environment/flake.lock"}
          '';
        in
        pkgs.buildEnv {
          name = "intentic-environment";
          paths = (import ./packages.nix { inherit pkgs; }) ++ [ carried ];
          # Headers and pkg-config files as well, so a build can find a library this profile carries.
          extraOutputsToInstall = [ "dev" ];
        };
    in
    {
      packages = nixpkgs.lib.genAttrs [ "x86_64-linux" "aarch64-linux" ] (system: { default = profile system; });
    };
}
`;

describe("environment nix", () => {
    let root = "";
    const config = (): string => join(root, "workspace/.intentic/config");
    const packages = (): string => readFileSync(join(config(), "nix/packages.nix"), "utf8");
    // The machine `environment nix` takes itself for, so a store "built elsewhere" can be staged.
    let here = process.arch;
    // PATH as the command finds it; a case staging what is found ahead of the profile sets its own.
    let path = "";
    const environment = (...args: string[]): { status: number | null; stdout: string; stderr: string } =>
        spawnSync(process.execPath, [CLI, ...args], {
            encoding: "utf8",
            env: {
                INTENTIC_NIX_ARCH: here,
                INTENTIC_NIX_RESTORE_LOG: join(root, "logs/restore.log"),
                PATH: path,
                INTENTIC_HEAVY_SHIMS_DIR: join(root, "heavy-shims"),
                INTENTIC_NIX_ROOT: join(root, "nix"),
                INTENTIC_NIX_BIN: join(root, "stub"),
                INTENTIC_NIX_CONF: join(root, "etc/nix.conf"),
                INTENTIC_NIX_LOCK: join(root, "lock"),
                INTENTIC_ENVIRONMENT_ROOT: join(root, "workspace"),
                INTENTIC_NIX_FLAKE: join(root, "intentic-flake"),
                NIX_STUB_STORE: join(root, "nix/store"),
                NIX_STUB_PACKAGES: "ffmpeg docker libreoffice",
                INTENTIC_PACKS_DIR: join(root, "packs"),
                INTENTIC_PACK_STAMPS_DIR: join(root, "stamps"),
                // No daemon: left to its defaults, `environment propose` here files real cards with the sandbox's own
                // daemon, which puts them in whichever conversation's turn is live (needs-cli.mjs TOKEN_PATH, PORT).
                INTENTIC_AGENT_TOKEN_PATH: join(root, "no-daemon.token"),
                SANDBOX_PORT: "1",
            },
        });
    const nix =(...args: string[]): { status: number | null; stdout: string; stderr: string } => environment("nix", ...args);
    const declare = (...attrs: string[]): void => {
        nix("add", ...attrs);
        // The store as a move that left it behind delivers it: empty, the declaration still in the workspace.
        rmSync(join(root, "nix"), { recursive: true, force: true });
        mkdirSync(join(root, "nix/store"), { recursive: true });
        mkdirSync(join(root, "nix/var/nix/profiles"), { recursive: true });
    };
    const profileBin = (name: string): string => join(root, "nix/var/nix/profiles/intentic/bin", name);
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
        here = process.arch;
        path = process.env["PATH"] ?? "";
        root = mkdtempSync(join(tmpdir(), "nix-cli-"));
        mkdirSync(join(root, "stub"));
        mkdirSync(join(root, "nix/store"), { recursive: true });
        mkdirSync(join(root, "nix/var/nix/profiles"), { recursive: true });
        for (const [name, script] of [
            ["nix", STUB_NIX],
            ["nix-env", STUB_NIX_ENV],
            ["nix-store", STUB_NIX_STORE],
        ] as const) {
            writeFileSync(join(root, "stub", name), script);
            chmodSync(join(root, "stub", name), 0o755);
        }
    });
    afterEach(() => rmSync(root, { recursive: true, force: true }));

    it("declares what it adds, builds a generation that has it, and lists it as in the profile", () => {
        const added = nix("add", "ripgrep", "nixpkgs#jq");
        expect(added.stdout).toContain("ripgrep, jq are in the profile now (generation 1)");
        expect(added.status).toBe(0);
        expect(packages()).toContain("  # intentic:packages:begin\n  ripgrep\n  jq\n  # intentic:packages:end\n");
        for (const name of ["flake.nix", "config.nix"]) {
            expect(existsSync(join(config(), "nix", name))).toBe(true);
        }
        expect(existsSync(join(root, "nix/var/nix/profiles/intentic/bin/jq"))).toBe(true);
        expect(readFileSync(join(root, "etc/nix.conf"), "utf8")).toContain("experimental-features = nix-command flakes");
        expect(nix("list").stdout).toMatch(/ripgrep\s+in the profile\n\s+jq\s+in the profile/);
    });

    it("puts the declaration back as it was when the build fails, and leaves the profile where it was", () => {
        nix("add", "ripgrep");
        const before = packages();
        const failed = nix("add", "broken");
        expect(failed.status).toBe(2);
        expect(failed.stdout).toContain("error: undefined variable 'broken'");
        expect(packages()).toBe(before);
        expect(existsSync(join(root, "nix/var/nix/profiles/intentic-2-link"))).toBe(false);
    });

    it("refuses what is not a nixpkgs attribute before touching anything", () => {
        const refused = nix("add", "rm -rf /");
        expect(refused.status).toBe(2);
        expect(refused.stdout).toContain("is not a nixpkgs attribute");
        expect(existsSync(join(config(), "nix"))).toBe(false);
    });

    it("declares Intentic's packages by intentic#name, after relocking the intentic input to the running image", () => {
        const added = nix("add", "intentic#codex");
        expect(added.status).toBe(0);
        expect(packages()).toContain("  # intentic:packages:begin\n  intentic.codex\n  # intentic:packages:end\n");
        const flake = readFileSync(join(config(), "nix/flake.nix"), "utf8");
        expect(flake).toContain(`inputs.intentic.url = "path:${join(root, "intentic-flake")}";`);
        expect(flake).toContain(`inputs.nixpkgs.follows = "intentic/nixpkgs";`);
        expect(readFileSync(join(root, "nix/flake-calls"), "utf8")).toBe(`flake update intentic --flake path:${join(config(), "nix")}\n`);
    });

    it("puts flake.lock back when the build after relocking fails", () => {
        nix("add", "ripgrep");
        writeFileSync(join(config(), "nix/flake.lock"), "the lock before\n");
        expect(nix("add", "broken").status).toBe(2);
        expect(readFileSync(join(config(), "nix/flake.lock"), "utf8")).toBe("the lock before\n");
    });

    it("replaces the prototype's untouched flake.nix with one taking the intentic input, and leaves an edited one alone", () => {
        mkdirSync(join(config(), "nix"), { recursive: true });
        writeFileSync(join(config(), "nix/flake.nix"), PROTOTYPE_FLAKE);
        nix("add", "ripgrep");
        expect(readFileSync(join(config(), "nix/flake.nix"), "utf8")).toContain("inputs.intentic.url");
        writeFileSync(join(config(), "nix/flake.nix"), `${PROTOTYPE_FLAKE}# mine\n`);
        nix("add", "jq");
        expect(readFileSync(join(config(), "nix/flake.nix"), "utf8")).toBe(`${PROTOTYPE_FLAKE}# mine\n`);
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

    it("rebuilds a profile behind its declaration, as a runner's is after a pull brings its parent's", () => {
        nix("add", "ripgrep");
        const declared = join(config(), "nix/packages.nix");
        const withRipgrep = packages();
        writeFileSync(declared, withRipgrep.replace(/^(\s*)ripgrep$/m, "$1ripgrep\n$1jq"));
        expect(existsSync(profileBin("jq"))).toBe(false);
        const restored = nix("restore");
        expect(restored.status).toBe(0);
        expect(restored.stdout).toContain("The profile is generation 2");
        expect(existsSync(profileBin("jq"))).toBe(true);
        // One it carries beyond the declaration is no reason.
        writeFileSync(declared, withRipgrep.replace(/^(\s*)ripgrep$/m, "$1jq"));
        expect(nix("restore").stdout).toContain("nothing to rebuild");
    });

    it("rebuilds at boot in the background, logging it, and starts nothing when the profile is there", async () => {
        declare("ripgrep");
        const booted = nix("boot");
        expect(booted.status).toBe(0);
        expect(booted.stderr).toContain("rebuilding the Nix profile from the workspace's declaration in the background");
        await waitFor(() => expect(existsSync(profileBin("ripgrep"))).toBe(true), { timeout: 20_000 });
        expect(readFileSync(join(root, "logs/restore.log"), "utf8")).toContain("environment nix restore");
        expect(nix("boot").stderr).toBe("");
    });

    it("empties a store built for another processor before rebuilding into it, and keeps one built for this one", () => {
        nix("add", "ripgrep");
        const nixBin = join(root, "nix/var/nix/profiles/intentic-nix/bin");
        mkdirSync(nixBin, { recursive: true });
        writeFileSync(join(nixBin, "nix"), elfHeader(process.arch === "arm64" ? 183 : 62));
        expect(nix("restore").stdout).toContain("nothing to rebuild");
        here = process.arch === "arm64" ? "x64" : "arm64";
        const restored = nix("restore");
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
    });

    it("keeps only the current generation when cleaned, frees what the others held, and says what rollback can no longer do", () => {
        expect(nix("clean").stdout).toContain("No generation to keep yet");
        nix("add", "ripgrep");
        nix("add", "jq");
        nix("remove", "ripgrep");
        const cleaned = nix("clean");
        expect(cleaned.stdout).toBe("Generation 3 is the only one kept; 2 store paths deleted, 1.5 GiB freed.\n");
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
        expect(proposed.stdout).toContain("nixpkgs has ffmpeg 1.0 (stand-in ffmpeg): `environment nix add ffmpeg` puts it on PATH now");
        expect(proposed.stdout).toContain("propose it again with --overlay");
        expect(nix("suggest", "FFmpeg").stdout).toBe("ffmpeg\t1.0\tstand-in ffmpeg\n");
        // A container engine is the image's even where nixpkgs has a package of that name; a name nixpkgs lacks is too.
        expect(nix("suggest", "docker").status).toBe(1);
        expect(nix("suggest", "android-studio-for-platform").status).toBe(1);
        // --overlay goes straight to filing the steps (no daemon answers here, so it stops there, with no Nix answer).
        const overlay = environment("propose", "ffmpeg", "--file", draft, "--overlay");
        expect(overlay.stdout).not.toContain("nixpkgs has");
        expect(overlay.status).not.toBe(4);
    });

    it("keeps a name nixpkgs lacks quiet, and says in one line when the check itself fails", () => {
        const draft = join(root, "nix-rust.Dockerfile");
        writeFileSync(draft, "RUN cargo install nix-rust\n");
        const missing = environment("propose", "nix-rust", "--file", draft);
        expect(missing.stdout).not.toContain("nixpkgs has");
        expect(missing.stderr).toBe("");
        const missed = nix("suggest", "nix-rust");
        expect(missed.status).toBe(1);
        expect(missed.stdout + missed.stderr).toBe("");
        const broken = environment("propose", "broken", "--file", draft);
        expect(broken.status).not.toBe(4);
        expect(broken.stderr).toBe(
            "environment: could not check nixpkgs for broken (nixpkgs#broken: error: undefined variable 'broken'); going on to the overlay.\n",
        );
        expect(nix("suggest", "broken")).toMatchObject({
            status: 2,
            stdout: "environment nix: nixpkgs#broken: error: undefined variable 'broken'\n",
            stderr: "",
        });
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
        path = [
            join(root, "heavy-shims/interpreters"),
            join(root, "heavy-shims"),
            join(root, "flutter/bin"),
            join(root, "cargo/bin"),
            join(root, "nix/var/nix/profiles/intentic/bin"),
            "/usr/bin",
            "/bin",
        ].join(":");
        const quiet = nix("add", "cargo", "python3", "cache");
        expect(quiet.status).toBe(0);
        expect(quiet.stdout).not.toContain("Still found first on PATH");
        const shadowed = nix("add", "rustc");
        expect(shadowed.status).toBe(0);
        expect(shadowed.stdout).toContain(`\nStill found first on PATH: ${join(root, "cargo/bin/rustc")}. That name runs the image's copy;`);
    });

    it("offers the office pack's tools from nixpkgs before the pack, and leaves a pack with no Nix twin to the image", () => {
        mkdirSync(join(root, "packs"));
        writeFileSync(join(root, "packs/office.Dockerfile"), "RUN apt-get install -y libreoffice-writer-nogui\n");
        writeFileSync(join(root, "packs/xwayland.Dockerfile"), "RUN apt-get install -y xwayland\n");
        const office = environment("propose", "office", "--pack");
        expect(office.status).toBe(4);
        expect(office.stdout).toContain(
            "nixpkgs has the office pack's tools (libreoffice poppler-utils liberation_ttf dejavu_fonts): `environment nix add libreoffice poppler-utils liberation_ttf dejavu_fonts` puts them on PATH now",
        );
        expect(environment("propose", "xwayland", "--pack").stdout).not.toContain("nixpkgs has");
        expect(environment("propose", "office", "--pack", "--overlay").stdout).not.toContain("nixpkgs has");
    });
});
