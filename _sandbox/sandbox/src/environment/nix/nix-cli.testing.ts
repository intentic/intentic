import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { packageRoot } from "@intentic/constants/node";

// `environment nix` (bin/environment-nix.mjs) against a stand-in for nix, with no store, no network and no mount. The
// stand-in builds a "generation" as Nix would lay it out: a folder with bin/<attr> per declared attribute and the
// declaration it was built from, linked as <profile>-<n>-link.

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

export const nixStore = (root: string): string => join(root, "nix");
export const nixDeclaration = (root: string): string => join(root, "workspace/.intentic/config/nix/packages.nix");
export const nixRestoreLog = (root: string): string => join(root, "logs/restore.log");

/** An empty store at `root`, as a new volume or a move that left the old one behind delivers it. */
export const emptyNixStore = (root: string): void => {
    mkdirSync(join(nixStore(root), "store"), { recursive: true });
    mkdirSync(join(nixStore(root), "var/nix/profiles"), { recursive: true });
};

export const stubNix = (root: string): void => {
    mkdirSync(join(root, "stub"));
    for (const [name, script] of Object.entries({ nix: STUB_NIX, "nix-env": STUB_NIX_ENV, "nix-store": STUB_NIX_STORE })) {
        writeFileSync(join(root, "stub", name), script);
        chmodSync(join(root, "stub", name), 0o755);
    }
    emptyNixStore(root);
};

/** The `environment` command over the stand-in, everything it reads or writes under `root`. */
export const runEnvironment = (root: string, args: readonly string[], env: Record<string, string | undefined> = {}): { status: number | null; stdout: string; stderr: string } =>
    spawnSync(process.execPath, [CLI, ...args], {
        encoding: "utf8",
        env: {
            PATH: process.env["PATH"] ?? "",
            // The machine it takes itself for, so a store "built elsewhere" can be staged.
            INTENTIC_NIX_ARCH: process.arch,
            INTENTIC_NIX_RESTORE_LOG: nixRestoreLog(root),
            INTENTIC_HEAVY_SHIMS_DIR: join(root, "heavy-shims"),
            INTENTIC_NIX_ROOT: nixStore(root),
            INTENTIC_NIX_BIN: join(root, "stub"),
            INTENTIC_NIX_CONF: join(root, "etc/nix.conf"),
            INTENTIC_NIX_LOCK: join(root, "lock"),
            INTENTIC_ENVIRONMENT_ROOT: join(root, "workspace"),
            INTENTIC_NIX_FLAKE: join(root, "intentic-flake"),
            NIX_STUB_STORE: join(nixStore(root), "store"),
            NIX_STUB_PACKAGES: "ffmpeg docker libreoffice",
            INTENTIC_PACKS_DIR: join(root, "packs"),
            INTENTIC_PACK_STAMPS_DIR: join(root, "stamps"),
            // No daemon: left to its defaults, `environment propose` here files real cards with the sandbox's own daemon,
            // which puts them in whichever conversation's turn is live (needs-cli.mjs TOKEN_PATH, PORT).
            INTENTIC_AGENT_TOKEN_PATH: join(root, "no-daemon.token"),
            SANDBOX_PORT: "1",
            ...env,
        },
    });
