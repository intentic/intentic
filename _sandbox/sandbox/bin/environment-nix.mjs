// `environment nix …`: CLIs and toolchains from nixpkgs, in a Nix profile of this sandbox's own that outlives image updates
// and changes without a rebuild or a restart (seed-skills/environment/SKILL.md, "Nix"; the README's "The Nix profile").
//
// WHY BESIDE THE OVERLAY. The overlay Dockerfile is built FROM the sandbox image, so every new image misses each of its
// layers and the whole environment installs again (one measured update spent 19 minutes recompiling llama.cpp), and any
// change to it recreates the container. Nix keeps its packages in /nix/store, which depends on nothing in the image: the
// store sits on storage of the sandbox's own, so an image update finds every package where it was, and a switch builds
// the profile's next generation beside the current one and flips one symlink that every shell and turn already has on
// PATH (environment-nix-path.sh, src/environment/nix/nix-profile.ts).
//
// WHERE THE STORE LIVES. /nix must be a real directory: Nix refuses a symlinked store. ic mounts the sandbox's own volume
// there (intentic-nix-<slug>, _hosts/ic src/sandbox/nix_store.rs) from its next recreate; until then a container allowed
// to mount (privileged, or a hosted VM) bind-mounts /history/nix onto /nix, here and again at every boot (`boot`, called
// by docker-entrypoint.sh). One store per sandbox, never one shared between sandboxes: root in one could otherwise
// rewrite store paths another one runs.
//
// No owner card: like a runtime `apt-get install`, this runs as the container's own root and changes nothing outside the
// container and its own volumes.

import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, readlinkSync, renameSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { arch, tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { die as dieAs } from "./needs-cli.mjs";

const COMMAND = "environment nix";
const die = (message) => dieAs(COMMAND, message);

// Overridable so a suite can run the commands against a folder of its own and a stand-in for nix; the image sets none. A
// root other than /nix is taken as given: no mount is checked or made for it, and Nix is never installed into it.
const ROOT = process.env.INTENTIC_NIX_ROOT ?? "/nix";
const FALLBACK = process.env.INTENTIC_NIX_FALLBACK ?? "/history/nix";
const CONF = process.env.INTENTIC_NIX_CONF ?? "/etc/nix/nix.conf";
const LOCK = process.env.INTENTIC_NIX_LOCK ?? "/run/lock/intentic-nix.lock";
// The profile the packages are in: the one every shell and turn has on PATH.
export const PROFILE = join(ROOT, "var/nix/profiles/intentic");
// Nix itself, in a profile of its own, so the package list never has to name it and no garbage collection takes it.
const NIX_PROFILE = join(ROOT, "var/nix/profiles/intentic-nix");
const NIX_BIN = process.env.INTENTIC_NIX_BIN ?? join(NIX_PROFILE, "bin");
// Where every generation keeps the definition it was built from (the flake below), so a rollback can put it back too.
const CARRIED = "share/intentic-environment";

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
const NIX_CONF = `# Written by \`environment nix\`, and again at every boot: single-user Nix as this container's root, no daemon.
experimental-features = nix-command flakes
build-users-group =
max-jobs = auto
substituters = https://cache.nixos.org
trusted-public-keys = cache.nixos.org-1:6NCHdD59X431o0gWypbMrAURkbJ16ZPMQFGspcDShjY=
ssl-cert-file = ${NIX_PROFILE}/etc/ssl/certs/ca-bundle.crt
`;

const NIXPKGS = "github:NixOS/nixpkgs/nixos-26.11";
const BEGIN = "# intentic:packages:begin";
const END = "# intentic:packages:end";

// The definition, in the workspace's config so it travels with the workspace: written once, then the owner's and the
// agents' to edit. Only the list between the markers in packages.nix is ever rewritten by this command.
const FLAKE = `# This sandbox's Nix profile (\`environment nix\`; the environment skill's "Nix" section says when to use it).
# The packages are listed in packages.nix and nixpkgs settings sit in config.nix; flake.lock pins nixpkgs, so every
# switch builds the same versions until \`nix flake update\` in this folder moves the pin.
{
  inputs.nixpkgs.url = "${NIXPKGS}";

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
            mkdir -p $out/${CARRIED}
            cp \${./packages.nix} $out/${CARRIED}/packages.nix
            \${pkgs.lib.optionalString (builtins.pathExists ./config.nix) "cp \${./config.nix} $out/${CARRIED}/config.nix"}
            \${pkgs.lib.optionalString (builtins.pathExists ./flake.lock) "cp \${./flake.lock} $out/${CARRIED}/flake.lock"}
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

const PACKAGES = `# The packages of this sandbox's Nix profile, by their nixpkgs attribute (https://search.nixos.org/packages).
# \`environment nix add|remove <attr>\` rewrites the list between the two marker lines and nothing else: an expression of
# your own (an Android SDK composed with androidenv, a Python with packages) goes after the end marker, inside the brackets.
{ pkgs }:
with pkgs; [
  ${BEGIN}
  ${END}
]
`;

const CONFIG = `# nixpkgs settings for this sandbox's Nix profile. Unfree packages (allowUnfree = true;) and the Android SDK's license
# (android_sdk.accept_license = true;) are refused until they are set here, and setting one accepts those terms.
{ }
`;

const USAGE = `environment nix — CLIs and toolchains from nixpkgs, kept across image updates, changed without a rebuild

  environment nix add <attr>…      declare nixpkgs packages (\`ripgrep\`, \`python3Packages.requests\`) and switch to a
                                   profile that has them; on a failed build the list is put back as it was
  environment nix remove <attr>…   take packages out of the declaration and switch
  environment nix switch           build the declaration (.intentic/config/nix/) as the profile's next generation
  environment nix rollback         go back to the previous generation, and put its declaration back
  environment nix list             the declared packages, and whether the current generation has each
  environment nix generations      the profile's generations, with what each one carried

The profile is ${PROFILE}; its bin/ is on PATH in every shell and turn, after Intentic's own commands and before
Debian's, so a switch reaches them at once. The first use installs Nix into the sandbox's own store at /nix (a few
minutes, once). No owner approval: it changes nothing outside this sandbox. Prefer it over the overlay for CLIs and
toolchains; GPU drivers, system services and vendor .debs stay in the overlay (the environment skill says why).`;

// ---- the declaration -------------------------------------------------------------------------------------------------

// A nixpkgs attribute path: Nix identifiers (letters, digits, `_`, `'`, `-`) joined by dots. `nixpkgs#x`, `nixpkgs.x` and
// `pkgs.x` name the same package, as people and search.nixos.org write it.
const ATTR = /^[A-Za-z_][A-Za-z0-9_'-]*(?:\.[A-Za-z_][A-Za-z0-9_'-]*)*$/;

export const attrOf = (input) => {
    const attr = String(input ?? "")
        .trim()
        .replace(/^(?:nixpkgs#|nixpkgs\.|pkgs\.|legacyPackages\.[^.]+\.)/, "");
    return ATTR.test(attr) && attr.length <= 128 ? attr : undefined;
};

// The attributes between the markers, in their order, once each. Undefined when either marker is missing: a file
// someone rewrote without them is theirs, and this command will not guess where the list is.
export const declaredPackages = (text) => {
    const lines = text.split("\n");
    const begin = lines.findIndex((line) => line.trim() === BEGIN);
    const end = lines.findIndex((line, index) => index > begin && line.trim() === END);
    if (begin === -1 || end === -1) {
        return undefined;
    }
    const attrs = lines
        .slice(begin + 1, end)
        .map((line) => line.replace(/#.*$/, "").trim())
        .filter((line) => line !== "");
    return [...new Set(attrs)];
};

// The file with the list between the markers replaced by `attrs`, one per line at the markers' indent; everything else
// as it was.
export const withPackages = (text, attrs) => {
    const lines = text.split("\n");
    const begin = lines.findIndex((line) => line.trim() === BEGIN);
    const end = lines.findIndex((line, index) => index > begin && line.trim() === END);
    if (begin === -1 || end === -1) {
        throw new Error(`packages.nix has no ${BEGIN} … ${END} lines`);
    }
    const indent = /^\s*/.exec(lines[begin])?.[0] ?? "  ";
    return [...lines.slice(0, begin + 1), ...[...new Set(attrs)].map((attr) => `${indent}${attr}`), ...lines.slice(end)].join("\n");
};

// `nix-env --list-generations` as rows: "   3   2026-12-09 01:02:03   (current)".
export const generationsOf = (output) =>
    output
        .split("\n")
        .map((line) => /^\s*(\d+)\s+(\S+\s+\S+)\s*(\(current\))?\s*$/.exec(line))
        .filter((match) => match !== null)
        .map((match) => ({ number: Number(match[1]), at: match[2], current: match[3] !== undefined }));

const definitionDir = (config) => join(config, "nix");

const ensureDefinition = (dir) => {
    mkdirSync(dir, { recursive: true });
    for (const [name, content] of [
        ["flake.nix", FLAKE],
        ["packages.nix", PACKAGES],
        ["config.nix", CONFIG],
    ]) {
        if (!existsSync(join(dir, name))) {
            writeFileSync(join(dir, name), content);
        }
    }
};

const readDeclared = (dir) => {
    const path = join(dir, "packages.nix");
    if (!existsSync(path)) {
        return { text: undefined, attrs: [] };
    }
    const text = readFileSync(path, "utf8");
    const attrs = declaredPackages(text);
    if (attrs === undefined) {
        return die(`${path} has no "${BEGIN}" … "${END}" lines, so the list cannot be edited by name: put them back around the attributes, or edit the file and run \`environment nix switch\``);
    }
    return { text, attrs };
};

// ---- the store and Nix itself ----------------------------------------------------------------------------------------

// The mount at `target` as /proc/self/mountinfo has it (the last one wins, as the kernel shows it), undefined when nothing
// is mounted there.
const mountAt = (target) => {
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
const storeKind = () => {
    if (ROOT !== "/nix") {
        return existsSync(ROOT) ? `${ROOT} (given)` : undefined;
    }
    const mount = mountAt("/nix");
    if (mount === undefined) {
        return undefined;
    }
    return mount.root.endsWith("/nix") && mount.root !== "/" ? `/nix, bound from ${FALLBACK} (this container mounted it)` : "/nix, the sandbox's own volume";
};

const emptyDir = (path) => {
    try {
        return readdirSync(path).length === 0;
    } catch {
        // allow(silent-catch): a folder that cannot be listed is not one to mount over.
        return false;
    }
};

// Makes /nix the sandbox's own storage, or says why it cannot be. Quiet when it already is.
const ensureStore = () => {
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

const writeConf = () => {
    if (existsSync(CONF) && readFileSync(CONF, "utf8") === NIX_CONF) {
        return;
    }
    mkdirSync(dirname(CONF), { recursive: true });
    writeFileSync(CONF, NIX_CONF);
};

const nixEnv = () => {
    const env = { ...process.env, NIX_CONF_DIR: dirname(CONF) };
    // A daemon is never what this store is driven through: single-user, as the container's root.
    delete env.NIX_REMOTE;
    return env;
};

// One program, its output streamed to stderr for a person watching and its tail kept for the error an agent reads (on
// stdout, which agents keep). stdout is collected apart when `capture` asks for it.
const run = (program, args, { input, capture = false } = {}) =>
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

const runOrDie = async (program, args, consequence, options) => {
    const result = await run(program, args, options);
    if (result.code !== 0) {
        return die(`${basename(program)} ${args.slice(0, 3).join(" ")} failed (exit ${result.code}); ${consequence}:\n${lastLines(result.tail)}`);
    }
    return result;
};

// Nix into the store, once per sandbox, the way the release's own single-user installer puts it there: its store paths
// copied in read-only, registered, and Nix set as a profile so it is a garbage-collection root.
const ensureNix = async () => {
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
            return die(`the Nix tarball from ${url} is not the one pinned here (sha256 ${digest}, expected ${release.sha256}): nothing was installed`);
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
            await runOrDie("cp", ["-RP", "--preserve=timestamps", join(unpacked, "store", entry), staging], "Nix is only partly in the store; run this again");
            spawnSync("chmod", ["-R", "a-w", staging]);
            spawnSync("chmod", ["+w", staging]);
            renameSync(staging, target);
            spawnSync("chmod", ["-w", target]);
            spawnSync("find", [target, "-depth", "-exec", "touch", "-hmd", "@1", "{}", "+"]);
        }
        await runOrDie(join(nix, "bin/nix-store"), ["--load-db"], "Nix is in the store but not registered; run this again", { input: join(unpacked, ".reginfo") });
        await runOrDie(join(nix, "bin/nix-env"), ["-p", NIX_PROFILE, "-i", nix, cacert], "Nix is in the store but has no profile; run this again");
    } finally {
        rmSync(work, { recursive: true, force: true });
    }
};

// ---- the profile -----------------------------------------------------------------------------------------------------

const currentGeneration = () => {
    try {
        return Number(/-(\d+)-link$/.exec(readlinkSync(PROFILE))?.[1]) || undefined;
    } catch {
        // allow(silent-catch): no profile link is no generation yet, which is what undefined says.
        return undefined;
    }
};

const generationLink = (number) => `${PROFILE}-${number}-link`;

const carriedPackages = (root) => {
    const path = join(root, CARRIED, "packages.nix");
    return existsSync(path) ? (declaredPackages(readFileSync(path, "utf8")) ?? []) : undefined;
};

const pathHint = () =>
    (process.env.PATH ?? "").split(":").includes(join(PROFILE, "bin"))
        ? ""
        : `\nThis shell's PATH predates the profile: new shells and turns have it; here, run export PATH="${join(PROFILE, "bin")}:$PATH".`;

// Builds the declaration as the profile's next generation and flips to it, or leaves the profile exactly as it was.
const switchProfile = async (dir) => {
    const result = await run(join(NIX_BIN, "nix"), ["build", "--no-link", "--print-out-paths", "--profile", PROFILE, `path:${dir}#default`], { capture: true });
    if (result.code !== 0) {
        return { ok: false, tail: nixError(result.tail) };
    }
    return { ok: true, generation: currentGeneration() };
};

const prepared = async (config) => {
    ensureStore();
    await ensureNix();
    const dir = definitionDir(config);
    ensureDefinition(dir);
    return dir;
};

const change = async (config, inputs, verb) => {
    if (inputs.length === 0) {
        return die(`name the nixpkgs attribute${verb === "add" ? "s to add" : "s to remove"}: \`environment nix ${verb} ripgrep\` (https://search.nixos.org/packages finds one)`);
    }
    const attrs = inputs.map((input) => attrOf(input) ?? die(`"${input}" is not a nixpkgs attribute: letters, digits, _, ' and - joined by dots, as search.nixos.org shows it`));
    const dir = await prepared(config);
    const { text, attrs: declared } = readDeclared(dir);
    const next = verb === "add" ? [...declared, ...attrs.filter((attr) => !declared.includes(attr))] : declared.filter((attr) => !attrs.includes(attr));
    if (verb === "remove" && next.length === declared.length) {
        process.stdout.write(`None of ${attrs.join(", ")} is declared: nothing changed. \`environment nix list\` shows what is.\n`);
        return;
    }
    const path = join(dir, "packages.nix");
    writeFileSync(path, withPackages(text, next));
    const switched = await switchProfile(dir);
    if (!switched.ok) {
        writeFileSync(path, text);
        return die(`the profile did not build, so it and ${path} are as they were:\n${switched.tail}`);
    }
    const are = attrs.length === 1 ? "is" : "are";
    process.stdout.write(
        verb === "add"
            ? `${attrs.join(", ")} ${are} in the profile now (generation ${switched.generation ?? "?"}), its commands on PATH as they are.${pathHint()}\n`
            : `${attrs.join(", ")} ${are} out of the profile now (generation ${switched.generation ?? "?"}).\n`,
    );
};

const switchCommand = async (config) => {
    const dir = await prepared(config);
    const switched = await switchProfile(dir);
    if (!switched.ok) {
        return die(`the profile did not build, so it is as it was:\n${switched.tail}`);
    }
    process.stdout.write(`The profile is generation ${switched.generation ?? "?"}, built from ${dir}.${pathHint()}\n`);
};

const rollback = async (config) => {
    ensureStore();
    const before = currentGeneration();
    if (before === undefined) {
        return die("there is no profile to roll back yet");
    }
    await ensureNix();
    await runOrDie(join(NIX_BIN, "nix-env"), ["-p", PROFILE, "--rollback"], "the profile is as it was");
    const now = currentGeneration();
    // The declaration the generation was built from goes back with it, so the next switch builds what is running.
    const dir = definitionDir(config);
    mkdirSync(dir, { recursive: true });
    const restored = [];
    for (const name of ["packages.nix", "config.nix", "flake.lock"]) {
        const carried = join(PROFILE, CARRIED, name);
        if (existsSync(carried)) {
            copyFileSync(carried, join(dir, name));
            spawnSync("chmod", ["u+w", join(dir, name)]);
            restored.push(name);
        }
    }
    const put = restored.length === 0 ? "it carries no declaration, so the one in place was left as it is" : `its ${restored.join(", ")} ${restored.length === 1 ? "is" : "are"} back in ${dir}`;
    process.stdout.write(`Rolled back from generation ${before} to ${now ?? "?"}; ${put}.\n`);
};

const list = (config) => {
    const { attrs } = readDeclared(definitionDir(config));
    const store = storeKind();
    const generation = currentGeneration();
    const live = generation === undefined ? undefined : carriedPackages(PROFILE);
    process.stdout.write(
        `Store: ${store ?? "not mounted here"}. Profile: ${generation === undefined ? "none yet" : `${PROFILE}, generation ${generation}`}. Declared in ${join(definitionDir(config), "packages.nix")}:\n`,
    );
    if (attrs.length === 0) {
        process.stdout.write("  nothing yet: `environment nix add <attr>` declares a package and builds the profile.\n");
    }
    const width = Math.max(0, ...attrs.map((attr) => attr.length));
    for (const attr of attrs) {
        const state = live?.includes(attr) === true ? "in the profile" : "declared, not built yet: `environment nix switch`";
        process.stdout.write(`  ${attr.padEnd(width)}  ${state}\n`);
    }
    for (const attr of (live ?? []).filter((built) => !attrs.includes(built))) {
        process.stdout.write(`  ${attr.padEnd(width)}  in the profile, no longer declared: \`environment nix switch\` takes it out\n`);
    }
};

const generations = async () => {
    if (currentGeneration() === undefined) {
        process.stdout.write("No generation yet: `environment nix add <attr>` builds the first.\n");
        return;
    }
    const { out } = await runOrDie(join(NIX_BIN, "nix-env"), ["-p", PROFILE, "--list-generations"], "nothing was read", { capture: true });
    for (const row of generationsOf(out)) {
        const carried = carriedPackages(generationLink(row.number));
        const what = carried === undefined ? "(no declaration carried)" : carried.length === 0 ? "(no packages)" : carried.join(" ");
        process.stdout.write(`${String(row.number).padStart(4)}  ${row.at}${row.current ? "  current" : "         "}  ${what}\n`);
    }
};

// At every boot (docker-entrypoint.sh), quiet unless something is wrong: a store kept on /history is bound onto /nix again
// (a container's mounts do not outlive it), and Nix's config is written again (/etc is the container's own layer). Does
// nothing in a sandbox that never used Nix.
const boot = () => {
    if (ROOT === "/nix" && mountAt("/nix") === undefined && existsSync(join(FALLBACK, "store")) && (!existsSync("/nix") || emptyDir("/nix"))) {
        mkdirSync("/nix", { recursive: true });
        const bound = spawnSync("mount", ["--bind", FALLBACK, "/nix"], { encoding: "utf8" });
        if (bound.status !== 0) {
            try {
                rmdirSync("/nix");
            } catch {
                // allow(silent-catch): an empty /nix left behind costs nothing but a PATH entry that resolves to nothing.
            }
            process.stderr.write(`intentic: the Nix store in ${FALLBACK} could not be bound onto /nix (${(bound.stderr ?? "").trim().split("\n")[0]}), so its tools are off PATH until it can\n`);
        }
    }
    if (existsSync(join(NIX_BIN, "nix"))) {
        writeConf();
    }
};

// Mutations run one at a time across the sandbox: two agents adding at once would each rewrite the list and race on the
// profile. The command runs again under flock(1) and the second waits for the first.
const MUTATING = new Set(["add", "remove", "switch", "rollback"]);

const locked = (verb) => {
    if (!MUTATING.has(verb) || process.env.INTENTIC_NIX_LOCKED === "1") {
        return false;
    }
    mkdirSync(dirname(LOCK), { recursive: true });
    const again = spawnSync("flock", ["-w", "3600", LOCK, process.execPath, ...process.argv.slice(1)], {
        stdio: "inherit",
        env: { ...process.env, INTENTIC_NIX_LOCKED: "1" },
    });
    if (again.error !== undefined) {
        return die(`flock could not run (${again.error.message}), so nothing was changed`);
    }
    process.exit(again.status ?? 2);
};

export const nixCommand = async (args, config) => {
    const [verb, ...rest] = args;
    if (verb === undefined || verb === "--help" || verb === "-h" || verb === "help") {
        process.stdout.write(`${USAGE}\n`);
        process.exit(verb === undefined || verb.startsWith("-") || verb === "help" ? 0 : 2);
    }
    if (verb === "boot") {
        return boot();
    }
    if (!["add", "remove", "switch", "rollback", "list", "generations"].includes(verb)) {
        process.stdout.write(`${USAGE}\n`);
        process.exit(2);
    }
    locked(verb);
    switch (verb) {
        case "add":
        case "remove":
            return change(config, rest, verb);
        case "switch":
            return switchCommand(config);
        case "rollback":
            return rollback(config);
        case "list":
            return list(config);
        default:
            return generations();
    }
};
