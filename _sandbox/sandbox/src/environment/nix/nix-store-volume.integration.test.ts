import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { packageRoot } from "@intentic/constants/node";
import { waitFor } from "@intentic/testing/bun";
import { LAST_IC_WITHOUT_NIX_VOLUME } from "../../hosts/flows/nix-volume-gate.js";
import { isNixVolumeRoot, NIX_VOLUME_MARK, nixMountRoot, readNixStoreVolume } from "./nix-store-volume.js";

// Where this sandbox's Nix store is, read in two places that must agree: by the daemon (nix-store-volume.ts, before it hands
// a device a recreate) and by `environment nix` (bin/environment-nix-store.mjs `placeOf`, before it builds or binds).

const STORE_MODULE = join(packageRoot(import.meta.url), "bin", "environment-nix-store.mjs");
// SAFETY: the module's export, pure, as bin/environment-nix-store.mjs declares it.
const { placeOf } = (await import(STORE_MODULE)) as {
    placeOf: (input: { mount?: { root: string }; mark?: { volume?: string }; given: boolean }) => { kind: string; volume?: string };
};
// The mounts as rog showed them (2026-12-09): the store volume, and the /history/nix bind a privileged container makes.
const VOLUME_ROOT = "/var/lib/docker/volumes/intentic-nix-sandbox-abc/_data";
const BIND_ROOT = "/var/lib/docker/volumes/intentic-history-sandbox-abc/_data/nix";
const mountinfoWith = (root: string | undefined): string =>
    [
        "3961 3951 8:64 /var/lib/docker/volumes/intentic-history-sandbox-abc/_data /history rw,relatime - ext4 /dev/sde rw",
        ...(root === undefined ? [] : [`3973 3951 8:64 ${root} /nix rw,relatime - ext4 /dev/sde rw`]),
        "",
    ].join("\n");

// `environment nix` (bin/environment-nix.mjs) once the sandbox's store has lived on its own volume, against a stand-in
// for nix and a staged mountinfo: the volume at the suite's root, or gone, as an ic 1.444.0 recreate left it on rog
// (2026-12-09). Gone, nothing may build or bind a second store: every command says where the packages are and what
// brings them back. An empty volume (a move between processors, a volume made again) is still the store, rebuilt into.

const CLI = join(packageRoot(import.meta.url), "bin", "environment");
const VOLUME = "intentic-nix-sandbox-abc";

// `nix flake update intentic --flake path:<dir>` and `nix build --no-link --print-out-paths --profile <p> path:<dir>#default`,
// enough of each to build a "generation" with bin/<attr> per declared attribute.
const STUB_NIX = `#!/bin/sh
set -eu
if [ "$1" = flake ]; then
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
n=1; while [ -e "$profile-$n-link" ]; do n=$((n + 1)); done
out="$NIX_STUB_STORE/gen-$n"
mkdir -p "$out/bin" "$out/share/intentic-environment"
cp "$dir/packages.nix" "$out/share/intentic-environment/packages.nix"
sed -n '/intentic:packages:begin/,/intentic:packages:end/p' "$dir/packages.nix" | grep -v intentic: | while read -r attr; do touch "$out/bin/$attr"; done
ln -s "$out" "$profile-$n-link"
ln -sfn "$(basename "$profile")-$n-link" "$profile"
echo "$out"
`;

describe("environment nix on a store volume", () => {
    let root = "";
    const store = (): string => join(root, "nix");
    const mark = (): string => join(root, "history/environment-nix-store.json");
    const packages = (): string => readFileSync(join(root, "workspace/.intentic/config/nix/packages.nix"), "utf8");
    const restoreLog = (): string => join(root, "logs/restore.log");
    // The volume mounted at the suite's root, as /proc/self/mountinfo shows Docker's, or nothing mounted there.
    const mounted = (volume: boolean): void => {
        writeFileSync(
            join(root, "mountinfo"),
            volume ? `3973 3951 8:64 /var/lib/docker/volumes/${VOLUME}/_data ${store()} rw,relatime - ext4 /dev/sde rw\n` : "",
        );
    };
    const nix = (...args: string[]): { status: number | null; stdout: string; stderr: string } =>
        spawnSync(process.execPath, [CLI, "nix", ...args], {
            encoding: "utf8",
            env: {
                PATH: process.env["PATH"] ?? "",
                INTENTIC_NIX_ROOT: store(),
                INTENTIC_NIX_MOUNTINFO: join(root, "mountinfo"),
                INTENTIC_NIX_VOLUME_MARK: mark(),
                INTENTIC_NIX_RESTORE_LOG: restoreLog(),
                INTENTIC_NIX_BIN: join(root, "stub"),
                INTENTIC_NIX_CONF: join(root, "etc/nix.conf"),
                INTENTIC_NIX_LOCK: join(root, "lock"),
                INTENTIC_NIX_ARCH: process.arch,
                INTENTIC_ENVIRONMENT_ROOT: join(root, "workspace"),
                INTENTIC_NIX_FLAKE: join(root, "intentic-flake"),
                NIX_STUB_STORE: join(store(), "store"),
            },
        });
    const emptyVolume = (): void => {
        rmSync(store(), { recursive: true, force: true });
        mkdirSync(join(store(), "store"), { recursive: true });
        mkdirSync(join(store(), "var/nix/profiles"), { recursive: true });
    };

    beforeEach(() => {
        root = mkdtempSync(join(tmpdir(), "nix-store-volume-"));
        mkdirSync(join(root, "stub"));
        writeFileSync(join(root, "stub/nix"), STUB_NIX);
        chmodSync(join(root, "stub/nix"), 0o755);
        emptyVolume();
        mounted(true);
    });
    afterEach(() => rmSync(root, { recursive: true, force: true }));

    it("remembers the volume once it is seen, and with it gone builds nothing, binds nothing and says what brings it back", async () => {
        expect(nix("add", "ripgrep").status).toBe(0);
        expect(JSON.parse(readFileSync(mark(), "utf8"))).toEqual({ volume: VOLUME, seenAt: expect.any(String) });
        expect(nix("list").stdout).toContain(`Store: ${store()}, the sandbox's own volume (${VOLUME}). Profile: ${store()}/var/nix/profiles/intentic, generation 1.`);

        // Recreated by an ic that does not mount it: nothing at the root any more.
        mounted(false);
        rmSync(store(), { recursive: true, force: true });
        const listed = nix("list");
        expect(listed.status).toBe(0);
        expect(listed.stdout).toContain(`Store: not mounted here. This sandbox's Nix store is the volume ${VOLUME}, and this container does not mount it`);
        expect(listed.stdout).toContain("an ic newer than 1.444.0");
        expect(listed.stdout).toMatch(/ripgrep\s+declared; built in the store volume, which this container does not mount/);
        expect(listed.stdout).not.toContain("environment nix switch");

        const before = packages();
        for (const args of [["add", "jq"], ["switch"], ["remove", "ripgrep"], ["rollback"], ["generations"], ["restore"]]) {
            const refused = nix(...args);
            expect(refused.status).toBe(2);
            expect(refused.stdout).toContain(`this sandbox's Nix store is the volume ${VOLUME}, and this container does not mount it`);
        }
        expect(packages()).toBe(before);

        const booted = nix("boot");
        expect(booted.status).toBe(0);
        expect(booted.stderr).toContain(`intentic: this sandbox's Nix store is the volume ${VOLUME}`);
        expect(booted.stderr).not.toContain("rebuilding");
        expect(readFileSync(restoreLog(), "utf8")).toContain(`Not rebuilding: this sandbox's Nix store is the volume ${VOLUME}`);
        await Bun.sleep(300);
        expect(existsSync(store())).toBe(false);
        // The suggestion `environment propose` asks for is the overlay's meanwhile: there is no store to add to.
        expect(nix("suggest", "ffmpeg").status).toBe(1);
    });

    it("rebuilds into a volume that came back empty, as after a move between processors", async () => {
        expect(nix("add", "ripgrep").status).toBe(0);
        // The target made the volume empty; the history volume, with its mark, came along.
        emptyVolume();
        const booted = nix("boot");
        expect(booted.stderr).toContain("rebuilding the Nix profile from the workspace's declaration in the background");
        await waitFor(() => expect(existsSync(join(store(), "var/nix/profiles/intentic/bin/ripgrep"))).toBe(true), { timeout: 20_000 });
    });
});

describe("where the store is, as the daemon and environment nix read it", () => {
    let dir = "";
    beforeEach(() => {
        dir = mkdtempSync(join(tmpdir(), "nix-store-place-"));
    });
    afterEach(() => rmSync(dir, { recursive: true, force: true }));

    test("the daemon reads /nix as the volume, not the /history/nix bind, and a remembered volume as detached", async () => {
        expect(nixMountRoot(mountinfoWith(VOLUME_ROOT))).toBe(VOLUME_ROOT);
        expect(nixMountRoot(mountinfoWith(undefined))).toBeUndefined();
        expect(isNixVolumeRoot(VOLUME_ROOT)).toBe(true);
        expect(isNixVolumeRoot(BIND_ROOT)).toBe(false);
        const read = async (root: string | undefined): Promise<string | undefined> => {
            writeFileSync(join(dir, "mountinfo"), mountinfoWith(root));
            return await readNixStoreVolume({ historyRoot: join(dir, "history"), mountinfo: join(dir, "mountinfo") });
        };
        expect(await read(VOLUME_ROOT)).toBe("mounted");
        expect(await read(BIND_ROOT)).toBeUndefined();
        expect(await read(undefined)).toBeUndefined();
        mkdirSync(join(dir, "history"));
        writeFileSync(join(dir, "history", NIX_VOLUME_MARK), `${JSON.stringify({ volume: "intentic-nix-sandbox-abc" })}\n`);
        expect(await read(undefined)).toBe("detached");
        expect(await read(BIND_ROOT)).toBe("detached");
        expect(await read(VOLUME_ROOT)).toBe("mounted");
    });

    test("environment nix tells a detached store from a sandbox that never had the volume", async () => {
        const volume = { root: VOLUME_ROOT };
        const bind = { root: BIND_ROOT };
        expect(placeOf({ mount: volume, given: false })).toEqual({ kind: "volume", volume: "intentic-nix-sandbox-abc" });
        // A restore into another sandbox: the volume mounted now is the one named.
        expect(placeOf({ mount: volume, mark: { volume: "intentic-nix-sandbox-old" }, given: false })).toEqual({ kind: "volume", volume: "intentic-nix-sandbox-abc" });
        expect(placeOf({ mark: { volume: "intentic-nix-sandbox-abc" }, given: false })).toEqual({ kind: "detached", volume: "intentic-nix-sandbox-abc" });
        // An older image's boot that bound /history/nix over a store it does not know is on a volume: still detached.
        expect(placeOf({ mount: bind, mark: { volume: "intentic-nix-sandbox-abc" }, given: false }).kind).toBe("detached");
        // Never a volume: the privileged fallback stands, bound or still to bind.
        expect(placeOf({ mount: bind, given: false })).toEqual({ kind: "bound" });
        expect(placeOf({ given: false })).toEqual({ kind: "none" });
        expect(placeOf({ given: true })).toEqual({ kind: "given" });
    });

    test("the daemon and environment nix name the same mark and the same last ic without the volume", () => {
        const store = readFileSync(STORE_MODULE, "utf8");
        expect(store).toContain(`export const LAST_IC_WITHOUT_STORE = "${LAST_IC_WITHOUT_NIX_VOLUME}";`);
        expect(store).toContain(`"/history/${NIX_VOLUME_MARK}"`);
    });
});
