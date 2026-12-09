import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { packageRoot } from "@intentic/constants/node";

// `environment nix` (bin/environment-nix.mjs) against a stand-in for nix: what the command does to the declaration and
// the profile, with no store, no network and no mount. The stand-in builds a "generation" as Nix would lay it out: a
// folder with bin/<attr> per declared attribute and the declaration it was built from, linked as <profile>-<n>-link.

const CLI = join(packageRoot(import.meta.url), "bin", "environment");

// nix build --no-link --print-out-paths --profile <profile> path:<dir>#default, nix-env -p <profile> --rollback and
// --list-generations, enough of each for the command. A declared attribute named `broken` fails the build as Nix would.
const STUB_NIX = `#!/bin/sh
set -eu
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
esac
`;

describe("environment nix", () => {
    let root = "";
    const config = (): string => join(root, "workspace/.intentic/config");
    const packages = (): string => readFileSync(join(config(), "nix/packages.nix"), "utf8");
    const nix = (...args: string[]): { status: number | null; stdout: string } =>
        spawnSync(process.execPath, [CLI, "nix", ...args], {
            encoding: "utf8",
            env: {
                PATH: process.env["PATH"] ?? "",
                INTENTIC_NIX_ROOT: join(root, "nix"),
                INTENTIC_NIX_BIN: join(root, "stub"),
                INTENTIC_NIX_CONF: join(root, "etc/nix.conf"),
                INTENTIC_NIX_LOCK: join(root, "lock"),
                INTENTIC_ENVIRONMENT_ROOT: join(root, "workspace"),
                NIX_STUB_STORE: join(root, "nix/store"),
            },
        });

    beforeEach(() => {
        root = mkdtempSync(join(tmpdir(), "nix-cli-"));
        mkdirSync(join(root, "stub"));
        mkdirSync(join(root, "nix/store"), { recursive: true });
        mkdirSync(join(root, "nix/var/nix/profiles"), { recursive: true });
        for (const [name, script] of [
            ["nix", STUB_NIX],
            ["nix-env", STUB_NIX_ENV],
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
});
