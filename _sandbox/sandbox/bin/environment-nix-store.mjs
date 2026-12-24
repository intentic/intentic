// The store and Nix itself, for `environment nix` (environment-nix.mjs): where /nix comes from, how Nix gets into it, the
// config it runs under, and running it. Split from that file by concern; copied beside it into /usr/local/bin.

import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
    closeSync,
    existsSync,
    mkdirSync,
    mkdtempSync,
    openSync,
    readdirSync,
    readFileSync,
    readSync,
    realpathSync,
    renameSync,
    rmdirSync,
    rmSync,
    writeFileSync,
} from "node:fs";
import { arch, tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { intenticCacheConf } from "./environment-nix-intentic.mjs";
import { die as dieAs } from "./needs-cli.mjs";

const COMMAND = "environment nix";
const die = (message) => dieAs(COMMAND, message);

// Overridable so a suite can run the commands against a folder of its own and a stand-in for nix; the image sets none. A
// root other than /nix is taken as given: no mount is checked or made for it, and Nix is never installed into it.
export const ROOT = process.env.INTENTIC_NIX_ROOT ?? "/nix";
export const FALLBACK = process.env.INTENTIC_NIX_FALLBACK ?? "/history/nix";
// Where a rebuild started at boot writes what it did (environment-nix.mjs `restore`): no shell watches it.
export const RESTORE_LOG = process.env.INTENTIC_NIX_RESTORE_LOG ?? "/history/logs/environment-nix-restore.log";
// Where the history volume remembers that the store lives on a volume of its own (THE STORE'S VOLUME, below). A given
// root reads and writes none unless a suite names one too, so a suite never touches the machine's own.
export const VOLUME_MARK = process.env.INTENTIC_NIX_VOLUME_MARK ?? (ROOT === "/nix" ? "/history/environment-nix-store.json" : undefined);
// What is mounted where. Overridable so a suite can stage a volume at its root, or take it away.
const MOUNTINFO = process.env.INTENTIC_NIX_MOUNTINFO ?? "/proc/self/mountinfo";
const CONF = process.env.INTENTIC_NIX_CONF ?? "/etc/nix/nix.conf";
// The profile the packages are in: the one every shell and turn has on PATH.
export const PROFILE = join(ROOT, "var/nix/profiles/intentic");
// Nix itself, in a profile of its own, so the package list never has to name it and no garbage collection takes it.
export const NIX_PROFILE = join(ROOT, "var/nix/profiles/intentic-nix");
export const NIX_BIN = process.env.INTENTIC_NIX_BIN ?? join(NIX_PROFILE, "bin");

// The Nix release bootstrapped into the store, and the SHA-256 its own installer (https://nixos.org/nix/install) checks
// each tarball against. What it then fetches from cache.nixos.org is checked against the cache's signing key, as Nix
// does by default (require-sigs).
const NIX_VERSION = "2.36.0";
const TARBALLS = {
    x64: { system: "x86_64-linux", sha256: "c4d1aed088f62aa729823cffa3269e880de6ce6102fecb8909f2821eedb2f2eb" },
    arm64: { system: "aarch64-linux", sha256: "ee696971de946d311699f6dd639cccc8c6734aec9a061b8e205de0ce6515e5ae" },
};

// Single-user Nix as the container's root, with no daemon and no build users. /etc is the container's own layer, so this
// is written again at every boot once the store holds Nix (`boot`). The certificate bundle is Nix's own, from the store,
// so fetching does not depend on what the image carries either. Independent derivations build in parallel rather than
// Nix's default of one at a time. That did not shorten the Android SDK, though: its parts come from Google, are never in
// the binary cache, and unpack one after another (about 12 of a 20-minute first switch on an 8-thread machine, either way).
//
// THE BUILD SANDBOX is on only where it can set itself up. A sandbox container as ic runs it by default (unprivileged,
// Docker's seccomp filter) refuses pivot_root even with CAP_SYS_ADMIN, and Nix's own `sandbox-fallback` does not catch
// that: its namespaces are made, then the build dies on "cannot pivot old root directory" (measured on rog, 2026-12-09;
// the first `environment nix add` in a real sandbox failed on it). So the same steps are tried first (buildSandboxWorks),
// and where they fail the config says `sandbox = false`: a build then runs as this container's root with no isolation of
// its own, as `make install` or `apt-get` run here do, and what it builds from comes signature-checked from the cache.
const nixConf = (sandboxed) => `# Written by \`environment nix\`, and again at every boot: single-user Nix as this container's root, no daemon.
experimental-features = nix-command flakes
build-users-group =
max-jobs = auto
substituters = https://cache.nixos.org
trusted-public-keys = cache.nixos.org-1:6NCHdD59X431o0gWypbMrAURkbJ16ZPMQFGspcDShjY=
ssl-cert-file = ${NIX_PROFILE}/etc/ssl/certs/ca-bundle.crt
${intenticCacheConf()}${sandboxed ? "" : "# This container refuses the build sandbox's pivot_root (Docker's seccomp filter), so builds run without it.\nsandbox = false\n"}`;

// Nix's build sandbox in miniature: a private mount namespace, a tmpfs, pivot_root into it. Once per process.
let sandboxProbe;
const buildSandboxWorks = () => {
    if (sandboxProbe === undefined) {
        const dir = mkdtempSync(join(tmpdir(), "intentic-nix-probe-"));
        const probe = spawnSync(
            "unshare",
            [
                "--mount",
                "--propagation",
                "private",
                "sh",
                "-c",
                'mount -t tmpfs none "$1" && mkdir "$1/old" && cd "$1" && pivot_root . old',
                "sh",
                dir,
            ],
            { stdio: "ignore" },
        );
        rmSync(dir, { recursive: true, force: true });
        sandboxProbe = probe.status === 0;
    }
    return sandboxProbe;
};

// The mount at `target` as /proc/self/mountinfo has it (the last one wins, as the kernel shows it), undefined when nothing
// is mounted there.
export const mountAt = (target) => {
    let found;
    try {
        for (const line of readFileSync(MOUNTINFO, "utf8").split("\n")) {
            const fields = line.split(" ");
            if (fields[4] === target) {
                const dash = fields.indexOf("-");
                found = { root: fields[3], source: fields[dash + 2] ?? "" };
            }
        }
    } catch {
        // allow(silent-catch): no mountinfo to read is no mount anybody can show, which is what undefined says.
        return undefined;
    }
    return found;
};

/* THE STORE'S VOLUME, REMEMBERED (2026-12-09). Once a container has the sandbox's own volume at /nix, the history volume
(which every recreate keeps) says so, and from then on that volume is the only store. A container started without it
(an ic from before it, which runs the container with no such mount: on rog an ic 1.444.0 rebuild left a 23 GB store
detached in its volume, every Nix tool gone) is told apart from a sandbox that never had one: nothing falls back to
FALLBACK or rebuilds, which would only make a second store while the first waits intact in the volume. Every command
and the boot say what happened and what brings it back. A sandbox that never had the volume keeps the bind, and a
volume that arrives empty (a move between processors, a volume made again) is still the store, rebuilt into. The daemon
refuses to hand a recreate to an ic that would drop the volume (src/hosts/flows/nix-volume-gate.ts reads this mark). */

// The newest ic release that runs a sandbox without its store volume (_hosts/ic nix_store.blood came after it).
export const LAST_IC_WITHOUT_STORE = "1.444.0";

// The bind ensureStore and boot make from FALLBACK: its root, the folder of its own filesystem the mount shows, is a nix
// folder; a volume's is the volume's own data folder. Pure.
const boundFromFallback = (mount) => mount.root !== "/" && mount.root.endsWith("/nix");

// The volume's name off its root as Docker lays it out (…/volumes/<name>/_data), else the one ic names the sandbox's
// (nix_store.rs `volume`), else undefined. Pure.
const volumeOf = (mount, container = process.env.SANDBOX_NAME ?? "") =>
    /\/volumes\/([^/]+)\/_data$/.exec(mount?.root ?? "")?.[1] ??
    (container.startsWith("intentic-sandbox-") && container.length > "intentic-sandbox-".length
        ? `intentic-nix-${container.slice("intentic-sandbox-".length)}`
        : undefined);

// A Docker volume name, as the engine accepts one.
const VOLUME_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;

// The mark as a volume name (undefined when it names none fit to show); undefined when there is no mark.
const readMark = () => {
    if (VOLUME_MARK === undefined || !existsSync(VOLUME_MARK)) {
        return undefined;
    }
    let named = "";
    try {
        named = String(JSON.parse(readFileSync(VOLUME_MARK, "utf8"))?.volume ?? "");
    } catch {
        // allow(silent-catch): a mark that does not parse still says a volume was seen; only its name is lost.
    }
    return { volume: VOLUME_NAME.test(named) ? named : undefined };
};

// Where the store is, from the mount at the root and what the history volume remembers: `volume` (the sandbox's own,
// mounted), `detached` (not mounted, or something else is, while the mark says it was), `bound` (FALLBACK, in a sandbox
// that never had the volume), `given` (a suite's root) or `none`. Pure.
export const placeOf = ({ mount, mark, given }) => {
    if (mount !== undefined && !boundFromFallback(mount)) {
        return { kind: "volume", volume: volumeOf(mount) ?? mark?.volume };
    }
    if (mark !== undefined) {
        return { kind: "detached", volume: mark.volume ?? volumeOf(undefined) };
    }
    if (mount !== undefined) {
        return { kind: "bound" };
    }
    return { kind: given ? "given" : "none" };
};

// This container's store, the mark written the first time it is seen on its volume (and again if the volume's name
// changed, a restore into another sandbox).
export const storePlace = () => {
    const mark = readMark();
    const place = placeOf({ mount: mountAt(ROOT), mark, given: ROOT !== "/nix" });
    if (place.kind === "volume" && VOLUME_MARK !== undefined && (mark === undefined || (place.volume !== undefined && mark.volume !== place.volume))) {
        try {
            mkdirSync(dirname(VOLUME_MARK), { recursive: true });
            writeFileSync(VOLUME_MARK, `${JSON.stringify({ volume: place.volume, seenAt: new Date().toISOString() })}\n`);
        } catch {
            // allow(silent-catch): a history volume that cannot be written loses only the warning a detached store would get.
        }
    }
    return place;
};

// What every command and the boot say about a detached store, so an agent reads one account of it.
export const detachedStore = (volume) =>
    `this sandbox's Nix store is the volume ${volume ?? "intentic-nix-<slug>"}, and this container does not mount it: it was started by an ic that does not (${LAST_IC_WITHOUT_STORE} or older). The packages are still in that volume, untouched. Restart or rebuild the sandbox through an ic newer than ${LAST_IC_WITHOUT_STORE} (update the Intentic agent on the computer that runs it) and they are back as they were. Nothing is built or bound in its place meanwhile: that would be a second store, and the first would stay out of reach.`;

// How the store is there, for `list`: undefined when it is not.
export const storeKind = (place = storePlace()) => {
    switch (place.kind) {
        case "given":
            return existsSync(ROOT) ? `${ROOT} (given)` : undefined;
        case "volume":
            return `${ROOT}, the sandbox's own volume${place.volume === undefined ? "" : ` (${place.volume})`}`;
        case "bound":
            return `${ROOT}, bound from ${FALLBACK} (this container mounted it)`;
        default:
            return undefined;
    }
};

export const emptyDir = (path) => {
    try {
        return readdirSync(path).length === 0;
    } catch {
        // allow(silent-catch): a folder that cannot be listed is not one to mount over.
        return false;
    }
};

// Makes /nix the sandbox's own storage, or says why it cannot be. Quiet when it already is.
export const ensureStore = () => {
    const place = storePlace();
    if (place.kind === "detached") {
        return die(detachedStore(place.volume));
    }
    if (place.kind !== "none") {
        return;
    }
    if (existsSync("/nix") && !emptyDir("/nix")) {
        return die(
            "/nix holds files of this container's own layer rather than a volume, so anything put there is lost on the next recreate. Move them away (they came from something other than `environment nix`) and run this again.",
        );
    }
    mkdirSync(FALLBACK, { recursive: true });
    mkdirSync("/nix", { recursive: true });
    const bound = spawnSync("mount", ["--bind", FALLBACK, "/nix"], { encoding: "utf8" });
    if (bound.status !== 0) {
        // Left absent, so a shell's `[ -d /nix ]` keeps the profile off PATH while there is none.
        try {
            rmdirSync("/nix");
        } catch {
            // allow(silent-catch): an empty /nix left behind costs nothing but a PATH entry that resolves to nothing.
        }
        return die(
            `Nix is not available in this sandbox yet: /nix is not a volume here, and this container may not mount one (${(bound.stderr || bound.error?.message || "mount failed").trim().split("\n")[0]}). The sandbox's own Nix volume arrives with its next update or restart through ic; until then, put the tool in the overlay (\`environment propose\`, the environment skill).`,
        );
    }
};

export const writeConf = () => {
    const conf = nixConf(buildSandboxWorks());
    if (existsSync(CONF) && readFileSync(CONF, "utf8") === conf) {
        return;
    }
    mkdirSync(dirname(CONF), { recursive: true });
    writeFileSync(CONF, conf);
};

const nixEnv = () => {
    const env = { ...process.env, NIX_CONF_DIR: dirname(CONF) };
    // A daemon is never what this store is driven through: single-user, as the container's root.
    delete env.NIX_REMOTE;
    return env;
};

// One program, its output streamed to stderr for a person watching and its tail kept for the error an agent reads (on
// stdout, which agents keep). stdout is collected apart when `capture` asks for it; `quiet` keeps stderr back too, for
// a caller whose program fails as an expected answer.
export const run = (program, args, { input, capture = false, quiet = false } = {}) =>
    new Promise((resolve) => {
        const fd = input === undefined ? undefined : openSync(input, "r");
        const child = spawn(program, args, { env: nixEnv(), stdio: [fd ?? "ignore", "pipe", "pipe"] });
        if (fd !== undefined) {
            closeSync(fd);
        }
        let tail = "";
        let out = "";
        const keep = (chunk) => {
            if (!quiet) {
                process.stderr.write(chunk);
            }
            tail = `${tail}${chunk.toString()}`.slice(-6000);
        };
        child.stdout.on("data", (chunk) => (capture ? (out += chunk.toString()) : keep(chunk)));
        child.stderr.on("data", keep);
        child.on("error", (error) => resolve({ code: 127, tail: error.message, out }));
        child.on("close", (code) => resolve({ code: code ?? 1, tail, out }));
    });

const lastLines = (text, count = 15) => text.trim().split("\n").slice(-count).join("\n");

// What a failed evaluation or build says, without the trace above it: from Nix's last `error:` line on (an undefined
// attribute, an unfree package refused, a hash mismatch), else the tail.
export const nixError = (tail) => {
    const lines = tail.trim().split("\n");
    const last = lines.findLastIndex((line) => /^\s*error: \S/.test(line));
    return last === -1 ? lastLines(tail, 25) : lines.slice(last, last + 25).join("\n");
};

export const runOrDie = async (program, args, consequence, options) => {
    const result = await run(program, args, options);
    if (result.code !== 0) {
        return die(`${basename(program)} ${args.slice(0, 3).join(" ")} failed (exit ${result.code}); ${consequence}:\n${lastLines(result.tail)}`);
    }
    return result;
};

// Nix into the store, once per sandbox, the way the release's own single-user installer puts it there: its store paths
// copied in read-only, registered, and Nix set as a profile so it is a garbage-collection root.
export const ensureNix = async () => {
    if (existsSync(join(NIX_BIN, "nix"))) {
        writeConf();
        return;
    }
    if (ROOT !== "/nix") {
        return die(`no nix at ${NIX_BIN}, and Nix is only ever installed into /nix`);
    }
    const release = TARBALLS[arch()];
    if (release === undefined) {
        return die(`Nix publishes no release for this machine's architecture (${arch()})`);
    }
    process.stderr.write(`${COMMAND}: installing Nix ${NIX_VERSION} into this sandbox's store (once; it stays across updates)\n`);
    const work = mkdtempSync(join(tmpdir(), "intentic-nix-"));
    try {
        const tarball = join(work, "nix.tar.xz");
        const url = `https://releases.nixos.org/nix/nix-${NIX_VERSION}/nix-${NIX_VERSION}-${release.system}.tar.xz`;
        await runOrDie("curl", ["-fsSL", "--retry", "3", url, "-o", tarball], "nothing was installed");
        const digest = createHash("sha256").update(readFileSync(tarball)).digest("hex");
        if (digest !== release.sha256) {
            return die(
                `the Nix tarball from ${url} is not the one pinned here (sha256 ${digest}, expected ${release.sha256}): nothing was installed`,
            );
        }
        await runOrDie("tar", ["-xJf", tarball, "-C", work], "nothing was installed");
        const unpacked = join(work, `nix-${NIX_VERSION}-${release.system}`);
        const installer = readFileSync(join(unpacked, "install"), "utf8");
        const nix = /^nix="(\/nix\/store\/[^"]+)"$/m.exec(installer)?.[1];
        const cacert = /^cacert="(\/nix\/store\/[^"]+)"$/m.exec(installer)?.[1];
        if (nix === undefined || cacert === undefined) {
            return die(`the Nix ${NIX_VERSION} tarball's installer names no nix or cacert store path: nothing was installed`);
        }
        mkdirSync(join(ROOT, "store"), { recursive: true });
        mkdirSync(join(ROOT, "var/nix"), { recursive: true });
        // Before the first nix command, which would otherwise look for the multi-user build group.
        writeConf();
        for (const entry of readdirSync(join(unpacked, "store"))) {
            const target = join(ROOT, "store", entry);
            if (existsSync(target)) {
                continue;
            }
            const staging = `${target}.${process.pid}`;
            rmSync(staging, { recursive: true, force: true });
            await runOrDie(
                "cp",
                ["-RP", "--preserve=timestamps", join(unpacked, "store", entry), staging],
                "Nix is only partly in the store; run this again",
            );
            spawnSync("chmod", ["-R", "a-w", staging]);
            spawnSync("chmod", ["+w", staging]);
            renameSync(staging, target);
            spawnSync("chmod", ["-w", target]);
            spawnSync("find", [target, "-depth", "-exec", "touch", "-hmd", "@1", "{}", "+"]);
        }
        await runOrDie(join(nix, "bin/nix-store"), ["--load-db"], "Nix is in the store but not registered; run this again", {
            input: join(unpacked, ".reginfo"),
        });
        await runOrDie(join(nix, "bin/nix-env"), ["-p", NIX_PROFILE, "-i", nix, cacert], "Nix is in the store but has no profile; run this again");
    } finally {
        rmSync(work, { recursive: true, force: true });
    }
};

// At every boot (docker-entrypoint.sh), quiet unless something is wrong: a store kept on /history is bound onto /nix again
// (a container's mounts do not outlive it), and Nix's config is written again (/etc is the container's own layer). Does
// nothing in a sandbox that never used Nix. A store whose volume this container lacks is never replaced by the bind; it
// is said, and the place handed back for the rest of the boot to say it too.
export const boot = () => {
    const place = storePlace();
    if (place.kind === "detached") {
        process.stderr.write(`intentic: ${detachedStore(place.volume)}\n`);
        return place;
    }
    if (place.kind === "none" && existsSync(join(FALLBACK, "store")) && (!existsSync("/nix") || emptyDir("/nix"))) {
        mkdirSync("/nix", { recursive: true });
        const bound = spawnSync("mount", ["--bind", FALLBACK, "/nix"], { encoding: "utf8" });
        if (bound.status !== 0) {
            try {
                rmdirSync("/nix");
            } catch {
                // allow(silent-catch): an empty /nix left behind costs nothing but a PATH entry that resolves to nothing.
            }
            process.stderr.write(
                `intentic: the Nix store in ${FALLBACK} could not be bound onto /nix (${(bound.stderr ?? "").trim().split("\n")[0]}), so its tools are off PATH until it can\n`,
            );
        }
    }
    if (existsSync(join(NIX_BIN, "nix"))) {
        writeConf();
    }
    return place;
};

// THE STORE'S ARCHITECTURE. A store is a volume, and a volume moves with its sandbox: one copied from an x86 computer to an
// ARM one (or back) holds binaries this one cannot run, Nix's own first. Read off the ELF header of the store's nix
// (e_machine, two bytes at offset 18), since nothing else in the store says which machine it was built for. Undefined for
// a file that is not an ELF executable of a known machine (a suite's stand-in script), which is never taken as foreign.
const ELF_MACHINES = { 62: "x64", 183: "arm64" };
export const elfArch = (path) => {
    let fd;
    try {
        fd = openSync(realpathSync(path), "r");
        const header = Buffer.alloc(20);
        if (readSync(fd, header, 0, 20, 0) < 20 || header.readUInt32BE(0) !== 0x7f454c46) {
            return undefined;
        }
        return ELF_MACHINES[header[5] === 2 ? header.readUInt16BE(18) : header.readUInt16LE(18)];
    } catch {
        // allow(silent-catch): no nix to read is no architecture to compare, which is what undefined says.
        return undefined;
    } finally {
        if (fd !== undefined) {
            closeSync(fd);
        }
    }
};

// The store holds a Nix built for another machine, so nothing in it runs here. Overridable so a suite can say which
// machine this is.
export const foreignStore = (here = process.env.INTENTIC_NIX_ARCH ?? arch()) => {
    const built = elfArch(join(NIX_PROFILE, "bin", "nix"));
    return built !== undefined && built !== here;
};

// Empties a store that holds nothing this machine can run: what is in it is downloaded again from the declaration
// (`restore`, environment-nix.mjs). The store's own folders only, never the mount itself, and its paths are read-only
// as Nix leaves them, so they are made writable first.
export const wipeStore = () => {
    for (const entry of ["store", "var"]) {
        const path = join(ROOT, entry);
        if (existsSync(path)) {
            spawnSync("chmod", ["-R", "u+w", path]);
            rmSync(path, { recursive: true, force: true });
        }
    }
    mkdirSync(join(ROOT, "store"), { recursive: true });
    mkdirSync(join(ROOT, "var/nix/profiles"), { recursive: true });
};

// ONE GENERATION KEPT (2026-12-22). Nothing ever deleted a generation, and each is a garbage-collection root for its whole
// closure: this sandbox's store stood at 24 GB with seven of them. Everything but the current generation goes, then every
// store path nothing refers to. Nix itself decides what that is: the profiles, what a build under way holds, and what any
// running process has open, mapped or named in its environment all stay, so a program started from an older generation
// keeps running. What goes with them is fetched again when asked for: `nix shell`'s one-off packages, and nixpkgs' own
// source, which the next switch downloads once. Under the same lock as every change, so never in the middle of a switch.
// Answers what Nix says it freed, undefined where nothing was unused.
export const cleanStore = async () => {
    for (const profile of [PROFILE, NIX_PROFILE].filter((path) => existsSync(path))) {
        await runOrDie(join(NIX_BIN, "nix-env"), ["-p", profile, "--delete-generations", "old"], "nothing was deleted from the store", { quiet: true });
    }
    const later = "the earlier generations are gone; the store keeps what they used until the next run";
    const { tail, out } = await runOrDie(join(NIX_BIN, "nix-store"), ["--gc"], later, { capture: true, quiet: true });
    return /[\d,]+ store paths deleted, [^\n]+ freed/.exec(`${tail}\n${out}`)?.[0];
};
