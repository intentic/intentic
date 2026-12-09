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
const CONF = process.env.INTENTIC_NIX_CONF ?? "/etc/nix/nix.conf";
// The profile the packages are in: the one every shell and turn has on PATH.
export const PROFILE = join(ROOT, "var/nix/profiles/intentic");
// Nix itself, in a profile of its own, so the package list never has to name it and no garbage collection takes it.
const NIX_PROFILE = join(ROOT, "var/nix/profiles/intentic-nix");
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
        for (const line of readFileSync("/proc/self/mountinfo", "utf8").split("\n")) {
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

// How the store is there, for `list`: undefined when it is not.
export const storeKind = () => {
    if (ROOT !== "/nix") {
        return existsSync(ROOT) ? `${ROOT} (given)` : undefined;
    }
    const mount = mountAt("/nix");
    if (mount === undefined) {
        return undefined;
    }
    return mount.root.endsWith("/nix") && mount.root !== "/"
        ? `/nix, bound from ${FALLBACK} (this container mounted it)`
        : "/nix, the sandbox's own volume";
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
    if (ROOT !== "/nix" || mountAt("/nix") !== undefined) {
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
// stdout, which agents keep). stdout is collected apart when `capture` asks for it.
export const run = (program, args, { input, capture = false } = {}) =>
    new Promise((resolve) => {
        const fd = input === undefined ? undefined : openSync(input, "r");
        const child = spawn(program, args, { env: nixEnv(), stdio: [fd ?? "ignore", "pipe", "pipe"] });
        if (fd !== undefined) {
            closeSync(fd);
        }
        let tail = "";
        let out = "";
        const keep = (chunk) => {
            process.stderr.write(chunk);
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
// nothing in a sandbox that never used Nix.
export const boot = () => {
    if (ROOT === "/nix" && mountAt("/nix") === undefined && existsSync(join(FALLBACK, "store")) && (!existsSync("/nix") || emptyDir("/nix"))) {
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
