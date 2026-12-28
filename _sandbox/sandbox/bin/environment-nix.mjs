// `environment nix …`: CLIs and toolchains from nixpkgs, in a Nix profile of this sandbox's own that outlives image updates
// and changes without a rebuild or a restart (seed-skills/environment/SKILL.md, "Nix").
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
// by docker-entrypoint.sh). Once the volume has been seen, /history remembers it, and a container started without it is
// told the store is detached rather than given a second one (environment-nix-store.mjs, "THE STORE'S VOLUME,
// REMEMBERED"). One store per sandbox, never one shared between sandboxes: root in one could otherwise rewrite store
// paths another one runs.
//
// No owner card: like a runtime `apt-get install`, this runs as the container's own root and changes nothing outside the
// container and its own volumes.

import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
    closeSync,
    copyFileSync,
    existsSync,
    mkdirSync,
    openSync,
    readdirSync,
    readFileSync,
    readlinkSync,
    realpathSync,
    rmSync,
    statSync,
    writeFileSync,
} from "node:fs";
import { basename, dirname, join, relative, sep } from "node:path";
import { writeFileAtomicSync } from "@intentic/base/fs";
import {
    boot,
    cleanStore,
    detachedStore,
    ensureNix,
    ensureStore,
    FALLBACK,
    foreignStore,
    nixError,
    NIX_BIN,
    PROFILE,
    RESTORE_LOG,
    ROOT,
    run,
    runOrDie,
    storeKind,
    storePlace,
    wipeStore,
} from "./environment-nix-store.mjs";
import { profileCommands, shadowNote } from "./environment-nix-shadow.mjs";
import { die as dieAs } from "./needs-cli.mjs";
import { followImage, INTENTIC_FLAKE, keepingLock, upgradeFlake } from "./environment-nix-intentic.mjs";

export { nixError, PROFILE };

const COMMAND = "environment nix";
const die = (message) => dieAs(COMMAND, message);

const LOCK = process.env.INTENTIC_NIX_LOCK ?? "/run/lock/intentic-nix.lock";
// Where every generation keeps the definition it was built from (the flake below), so a rollback can put it back too.
const CARRIED = "share/intentic-environment";

const BEGIN = "# intentic:packages:begin";
const END = "# intentic:packages:end";

// The definition, in the workspace's config so it travels with the workspace: written once, then the owner's and the
// agents' to edit. Only the list between the markers in packages.nix is ever rewritten by this command.
const FLAKE = `# This sandbox's Nix profile (\`environment nix\`; the environment skill's "Nix" section says when to use it).
# The packages are listed in packages.nix and nixpkgs settings sit in config.nix. \`intentic\` is the image's copy of
# Intentic's flake (\`intentic.codex\`, \`intentic.rust\`, …), whose nixpkgs this one follows: every switch relocks it to the
# running image, so flake.lock follows the image's release. Give nixpkgs a url of its own to pin it apart.
{
  inputs.intentic.url = "path:${INTENTIC_FLAKE}";
  inputs.nixpkgs.follows = "intentic/nixpkgs";

  outputs = { self, nixpkgs, intentic }:
    let
      profile = system:
        let
          pkgs = import nixpkgs {
            inherit system;
            config = if builtins.pathExists ./config.nix then import ./config.nix else { };
            overlays = [ intentic.overlays.default ];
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

const PACKAGES = `# The packages of this sandbox's Nix profile, by their nixpkgs attribute (https://search.nixos.org/packages), or
# Intentic's (\`intentic.codex\`; they are under nix/pkgs in the sandbox package).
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

  environment nix add <attr>…      declare nixpkgs packages (\`ripgrep\`, \`python3Packages.requests\`) or Intentic's
                                   (\`intentic#codex\`, \`intentic.rust\`) and switch to a profile that has them; on a
                                   failed build the list is put back as it was
  environment nix remove <attr>…   take packages out of the declaration and switch
  environment nix switch           build the declaration (.intentic/config/nix/) as the profile's next generation
  environment nix rollback         go back to the previous generation, and put its declaration back; the daily cleanup
                                   keeps only the current one, so this undoes a change of the last day
  environment nix list             the declared packages, and whether the current generation has each
  environment nix generations      the profile's generations, with what each one carried
  environment nix clean            keep only the current generation and delete what nothing uses from the store; the
                                   sandbox runs it once a day

The profile is ${PROFILE}; its bin/ is on PATH in every shell and turn, after Intentic's own commands and before
Debian's, so a switch reaches them at once. The first use installs Nix into the sandbox's own store at /nix (a few
minutes, once). No owner approval: it changes nothing outside this sandbox. Prefer it over the overlay for CLIs and
toolchains; GPU drivers, system services and vendor .debs stay in the overlay (the environment skill says why).

The store is a cache of the declaration: when the sandbox starts with packages declared and no profile to run them
(it moved to another computer, its store was lost, or the store was built for another kind of processor), the profile
is rebuilt from the declaration in the background, and ${RESTORE_LOG} follows it. A store whose volume this container
was started without is not rebuilt: every command says so, and what brings the volume back.`;

// ---- the declaration -------------------------------------------------------------------------------------------------

// A nixpkgs attribute path: Nix identifiers (letters, digits, `_`, `'`, `-`) joined by dots. `nixpkgs#x`, `nixpkgs.x` and
// `pkgs.x` name the same package, as people and search.nixos.org write it; `intentic#x` is Intentic's `intentic.x`.
const ATTR = /^[A-Za-z_][A-Za-z0-9_'-]*(?:\.[A-Za-z_][A-Za-z0-9_'-]*)*$/;

export const attrOf = (input) => {
    const attr = String(input ?? "")
        .trim()
        .replace(/^(?:nixpkgs#|nixpkgs\.|pkgs\.|legacyPackages\.[^.]+\.)/, "")
        .replace(/^intentic#/, "intentic.");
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
    upgradeFlake(dir, FLAKE);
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

// Copies the declaration the current generation was built from into `dir`: every file it carries, or only those `dir`
// lacks. Answers the names it put there.
const putCarriedBack = (dir, { onlyMissing }) => {
    const names = ["packages.nix", "config.nix", "flake.lock"].filter(
        (name) => existsSync(join(PROFILE, CARRIED, name)) && !(onlyMissing && existsSync(join(dir, name))),
    );
    if (names.length > 0) {
        mkdirSync(dir, { recursive: true });
    }
    for (const name of names) {
        copyFileSync(join(PROFILE, CARRIED, name), join(dir, name));
        // the store's files are read-only, and these are to be edited.
        spawnSync("chmod", ["u+w", join(dir, name)]);
    }
    return names;
};

// A DECLARATION THAT WENT MISSING COMES BACK FROM THE PROFILE, asked before anything reads it or writes the empty one.
// Every agent's checkout mounts this one folder and git ignores it, so whatever empties it does so for all of them and
// leaves no trace. On 2026-12-27 something did, and the next command, only asking nixpkgs about a tool, wrote the empty
// template in its place: the switch after that would have taken Cargo, wasm-bindgen and MinGW from every agent.
// Someone who wants none declares none, in a packages.nix that is there.
const recoverDefinition = (dir) => {
    if (existsSync(join(dir, "packages.nix"))) {
        return;
    }
    if (putCarriedBack(dir, { onlyMissing: true }).includes("packages.nix")) {
        process.stderr.write(`environment nix: ${join(dir, "packages.nix")} was missing, so it was put back from the profile (generation ${currentGeneration() ?? "?"}).\n`);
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
        return die(
            `${path} has no "${BEGIN}" … "${END}" lines, so the list cannot be edited by name: put them back around the attributes, or edit the file and run \`environment nix switch\``,
        );
    }
    return { text, attrs };
};

// ---- the profile -----------------------------------------------------------------------------------------------------

const currentGeneration = () => {
    try {
        return Number(/-(\d+)-link$/.exec(readlinkSync(PROFILE))?.[1]) || undefined;
    } catch {
        // no profile link is no generation yet, which is what undefined says.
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

const IGNORED_DECLARATION_FILES = new Set(["flake.lock", "keep-in-image.json"]);
const SHA256_TAG = /^sha256:[0-9a-f]{64}$/;

// Regular files only for the declaration folder: a path: flake does not follow symlinks out of it.
const declarationFilesUnder = (dir, base = dir) => {
    if (!existsSync(dir)) {
        return [];
    }
    const out = [];
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) {
            out.push(...declarationFilesUnder(full, base));
        } else if (entry.isFile()) {
            out.push(relative(base, full).split(sep).join("/"));
        }
    }
    return out.sort();
};

// Carried files inside a Nix buildEnv are symlinks into /nix/store: follow them with a cycle guard and skip env.d/.
const carriedFilesUnder = (dir, base = dir, seen = new Set()) => {
    if (!existsSync(dir)) {
        return [];
    }
    let real;
    try {
        real = realpathSync(dir);
    } catch {
        return [];
    }
    if (seen.has(real)) {
        return [];
    }
    seen.add(real);
    const out = [];
    for (const name of readdirSync(dir).sort()) {
        const full = join(dir, name);
        const rel = relative(base, full).split(sep).join("/");
        if (rel === "env.d" || rel.startsWith("env.d/") || IGNORED_DECLARATION_FILES.has(rel)) {
            continue;
        }
        let info;
        try {
            info = statSync(full);
        } catch {
            continue;
        }
        if (info.isDirectory()) {
            out.push(...carriedFilesUnder(full, base, seen));
        } else if (info.isFile()) {
            out.push({ path: rel, bytes: readFileSync(full) });
        }
    }
    return out;
};

// Matches src/environment/nix/nix-declaration.ts nixDeclarationHash byte for byte.
const hashDeclarationEntries = (entries) => {
    const hash = createHash("sha256");
    const relevant = [...entries].sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0));
    for (const entry of relevant) {
        hash.update(JSON.stringify(entry.path));
        hash.update("\0");
        hash.update(String(entry.bytes.length));
        hash.update("\0");
        hash.update(entry.bytes);
        hash.update("\0");
    }
    return `sha256:${hash.digest("hex")}`;
};

export const declarationHash = (dir) => {
    const paths = declarationFilesUnder(dir).filter((path) => !IGNORED_DECLARATION_FILES.has(path));
    if (!paths.includes("packages.nix")) {
        return undefined;
    }
    return hashDeclarationEntries(paths.map((path) => ({ path, bytes: readFileSync(join(dir, path)) })));
};

const carriedDeclarationHash = (root) => {
    const entries = carriedFilesUnder(join(root, CARRIED));
    return entries.length === 0 ? undefined : hashDeclarationEntries(entries);
};

const provenancePath = (number) => `${PROFILE}-${number}-declaration.json`;

const writeProvenance = (number, hash, sourceHash) => {
    if (number === undefined || hash === undefined) {
        return;
    }
    let storePath;
    try {
        storePath = realpathSync(generationLink(number));
    } catch {
        return;
    }
    const record = { version: 1, storePath, hash };
    if (sourceHash !== undefined && sourceHash !== hash) {
        record.sourceHash = sourceHash;
    }
    const target = provenancePath(number);
    writeFileAtomicSync(target, `${JSON.stringify(record)}\n`);
};

// Strict JSON string check for standalone .mjs (copied into /usr/local/bin without node_modules/zod).
const sha256Tag = (value) => (String(value) === value && SHA256_TAG.test(value) ? value : undefined);

const parseProvenance = (text, storePath) => {
    const raw = JSON.parse(text);
    const hash = sha256Tag(raw?.hash);
    if (raw?.version !== 1 || raw.storePath !== storePath || hash === undefined) {
        return undefined;
    }
    return { hash, sourceHash: sha256Tag(raw.sourceHash) };
};

const readProvenance = (profile = PROFILE) => {
    let generation;
    let storePath;
    try {
        generation = Number(/-(\d+)-link$/.exec(readlinkSync(profile))?.[1]) || undefined;
        storePath = realpathSync(profile);
    } catch {
        return undefined;
    }
    if (generation !== undefined) {
        try {
            const parsed = parseProvenance(readFileSync(`${profile}-${generation}-declaration.json`, "utf8"), storePath);
            if (parsed !== undefined) {
                return parsed;
            }
        } catch {
            // missing or corrupt sidecar falls back to the carried files inside the store path.
        }
    }
    const carried = carriedDeclarationHash(profile);
    return carried === undefined ? undefined : { hash: carried, sourceHash: undefined };
};

const pruneProvenance = () => {
    const dir = dirname(PROFILE);
    const prefix = `${basename(PROFILE)}-`;
    const suffix = "-declaration.json";
    if (!existsSync(dir)) {
        return;
    }
    for (const name of readdirSync(dir)) {
        if (name.startsWith(prefix) && name.endsWith(suffix)) {
            const number = name.slice(prefix.length, -suffix.length);
            if (/^\d+$/.test(number) && !existsSync(generationLink(Number(number)))) {
                rmSync(join(dir, name), { force: true });
            }
        }
    }
};

// Builds the declaration as the profile's next generation and flips to it, or leaves the profile and flake.lock exactly
// as they were. The intentic input first follows the running image (environment-nix-intentic.mjs).
const switchProfile = (dir, sourceHash) =>
    keepingLock(dir, async () => {
        const builtHash = declarationHash(dir);
        const followed = await followImage(dir, (args) => run(join(NIX_BIN, "nix"), args));
        const result =
            followed.code === 0
                ? await run(join(NIX_BIN, "nix"), ["build", "--no-link", "--print-out-paths", "--profile", PROFILE, `path:${dir}#default`], {
                      capture: true,
                  })
                : followed;
        if (result.code !== 0) {
            return { ok: false, tail: nixError(result.tail) };
        }
        const generation = currentGeneration();
        writeProvenance(generation, builtHash, sourceHash);
        return { ok: true, generation };
    });

const prepared = async (config) => {
    ensureStore();
    await ensureNix();
    const dir = definitionDir(config);
    recoverDefinition(dir);
    ensureDefinition(dir);
    return dir;
};

const change = async (config, inputs, verb) => {
    if (inputs.length === 0) {
        return die(
            `name the nixpkgs attribute${verb === "add" ? "s to add" : "s to remove"}: \`environment nix ${verb} ripgrep\` (https://search.nixos.org/packages finds one)`,
        );
    }
    const attrs = inputs.map(
        (input) =>
            attrOf(input) ?? die(`"${input}" is not a nixpkgs attribute: letters, digits, _, ' and - joined by dots, as search.nixos.org shows it`),
    );
    const dir = await prepared(config);
    const { text, attrs: declared } = readDeclared(dir);
    const next =
        verb === "add" ? [...declared, ...attrs.filter((attr) => !declared.includes(attr))] : declared.filter((attr) => !attrs.includes(attr));
    if (verb === "remove" && next.length === declared.length) {
        process.stdout.write(`None of ${attrs.join(", ")} is declared: nothing changed. \`environment nix list\` shows what is.\n`);
        return;
    }
    const path = join(dir, "packages.nix");
    writeFileSync(path, withPackages(text, next));
    const before = profileCommands();
    const switched = await switchProfile(dir);
    if (!switched.ok) {
        writeFileSync(path, text);
        return die(`the profile did not build, so it and ${path} are as they were:\n${switched.tail}`);
    }
    const are = attrs.length === 1 ? "is" : "are";
    process.stdout.write(
        verb === "add"
            ? `${attrs.join(", ")} ${are} in the profile now (generation ${switched.generation ?? "?"}), its commands on PATH as they are.${pathHint()}${shadowNote(before)}\n`
            : `${attrs.join(", ")} ${are} out of the profile now (generation ${switched.generation ?? "?"}).\n`,
    );
};

const switchCommand = async (config, sourceHash) => {
    const dir = await prepared(config);
    const switched = await switchProfile(dir, sourceHash);
    if (!switched.ok) {
        return die(`the profile did not build, so it is as it was:\n${switched.tail}`);
    }
    process.stdout.write(`The profile is generation ${switched.generation ?? "?"}, built from ${dir}.${pathHint()}\n`);
};

// ---- a store that does not match its declaration -----------------------------------------------------------------------

// The declaration asks for something: a declared attribute, or an expression of someone's own outside the markers (an
// Android SDK composed with androidenv, a let binding, or a file without markers).
export const declaresSomething = (text) => {
    const attrs = declaredPackages(text);
    if (attrs === undefined || attrs.length > 0) {
        return true;
    }
    const lines = text.split("\n");
    const begin = lines.findIndex((line) => line.trim() === BEGIN);
    const end = lines.findIndex((line, index) => index > begin && line.trim() === END);
    const rest = [...lines.slice(0, begin), ...lines.slice(end + 1)]
        .map((line) => line.replace(/#.*$/, "").trim())
        .filter((line) => line !== "")
        .join(" ")
        .replace(/\s+/g, " ");
    return !["", "{ pkgs }: with pkgs; [ ]", "{ pkgs }: [ ]"].includes(rest);
};

// Whether this sandbox has a store to put a profile in, without making one: the volume ic mounts, a store kept on
// /history, or a root a suite gave. Never a store whose volume this container lacks.
const storeAvailable = (place = storePlace()) =>
    place.kind === "volume" ||
    place.kind === "bound" ||
    (place.kind === "none" && existsSync(join(FALLBACK, "store"))) ||
    (place.kind === "given" && existsSync(ROOT));

// A command that would build or read the store stops here while its volume is not mounted (environment-nix-store.mjs).
const refuseDetached = (place = storePlace()) => (place.kind === "detached" ? die(detachedStore(place.volume)) : place);

// Why the profile must be built again from the declaration, undefined when it need not: the store is a cache of the
// workspace's declaration, so a store that arrived empty, one built for another processor, or a profile whose declaration
// provenance does not match the workspace's declaration (missing attrs, removed attrs, custom expressions, same-name
// definition changes, config.nix/flake.nix/helper-file changes) is rebuilt rather than left stale.
const restoreReason = (config) => {
    const dir = definitionDir(config);
    const path = join(dir, "packages.nix");
    const text = existsSync(path) ? readFileSync(path, "utf8") : undefined;
    if (text === undefined || !storeAvailable()) {
        return undefined;
    }
    const hasProfile = currentGeneration() !== undefined && existsSync(PROFILE);
    if (!hasProfile && !declaresSomething(text)) {
        return undefined;
    }
    if (foreignStore()) {
        return "its store was built for another kind of processor";
    }
    if (!hasProfile) {
        return "the store holds no profile for the packages it declares";
    }
    const wanted = declarationHash(dir);
    const built = readProvenance(PROFILE);
    if (wanted !== undefined && (built?.hash === wanted || built?.sourceHash === wanted)) {
        return undefined;
    }
    const carried = carriedPackages(PROFILE);
    const lacking = carried === undefined ? [] : (declaredPackages(text) ?? []).filter((attr) => !carried.includes(attr));
    if (lacking.length > 0) {
        return `the profile lacks ${lacking.join(", ")}, which the declaration names`;
    }
    return built === undefined
        ? "the profile records no declaration provenance matching the workspace's declaration"
        : "the workspace's Nix declaration changed since the profile was built";
};

// At every start (docker-entrypoint.sh): the store bound and configured (`boot`), then, when the profile must be built
// again, the rebuild started in the background so the daemon does not wait minutes of downloads for it. It takes the same
// lock as `add`, so an agent's change made meanwhile waits for it rather than racing it. A store whose volume this
// container lacks is never rebuilt: the restore log, where a person looking for the rebuild is sent, says why.
const bootCommand = (config) => {
    const place = boot();
    if (place.kind === "detached") {
        try {
            mkdirSync(dirname(RESTORE_LOG), { recursive: true });
            writeFileSync(RESTORE_LOG, `${new Date().toISOString()} environment nix boot\nNot rebuilding: ${detachedStore(place.volume)}\n`, { flag: "a" });
        } catch {
            // the boot's own stderr line (environment-nix-store.mjs boot) already said it.
        }
        return;
    }
    recoverDefinition(definitionDir(config));
    const reason = restoreReason(config);
    if (reason === undefined) {
        return;
    }
    mkdirSync(dirname(RESTORE_LOG), { recursive: true });
    const fd = openSync(RESTORE_LOG, "a");
    const child = spawn(process.execPath, [process.argv[1], "nix", "restore"], { detached: true, stdio: ["ignore", fd, fd] });
    closeSync(fd);
    child.unref();
    process.stderr.write(
        `intentic: rebuilding the Nix profile from the workspace's declaration in the background, because ${reason}; ${RESTORE_LOG} follows it\n`,
    );
};

const restore = async (config) => {
    process.stdout.write(`${new Date().toISOString()} environment nix restore\n`);
    refuseDetached();
    // Asked again under the lock: an agent's `add` that ran first may have built the profile already.
    const reason = restoreReason(config);
    if (reason === undefined) {
        process.stdout.write("The profile matches its declaration: nothing to rebuild.\n");
        return;
    }
    const sourceHash = declarationHash(definitionDir(config));
    if (foreignStore()) {
        wipeStore();
        process.stdout.write(
            "Emptied the store: it was built for another kind of processor, so nothing in it ran here. Its generations went with it.\n",
        );
    }
    await switchCommand(config, sourceHash);
};

// Whether any generation before `number` is still linked; the numbers need not be next to each other.
const earlierGeneration = (number) => Array.from({ length: number - 1 }, (_, index) => index + 1).some((earlier) => existsSync(generationLink(earlier)));

// The profile down to its current generation, and the store to what something uses (environment-nix-store.mjs).
const clean = async () => {
    refuseDetached();
    if (!storeAvailable() || !existsSync(join(NIX_BIN, "nix-env"))) {
        process.stdout.write("No Nix store here yet: nothing to clean.\n");
        return;
    }
    const freed = await cleanStore();
    pruneProvenance();
    const current = currentGeneration();
    const kept = current === undefined ? "No generation to keep yet" : `Generation ${current} is the only one kept`;
    process.stdout.write(`${kept}; ${freed ?? "the store holds nothing unused"}.\n`);
};

const rollback = async (config) => {
    ensureStore();
    const before = currentGeneration();
    if (before === undefined) {
        return die("there is no profile to roll back yet");
    }
    if (!earlierGeneration(before)) {
        return die(
            `generation ${before} is the only one kept: the daily cleanup (\`environment nix clean\`) removes the ones before it. Change the declaration back with \`environment nix add\` or \`remove\` instead`,
        );
    }
    await ensureNix();
    await runOrDie(join(NIX_BIN, "nix-env"), ["-p", PROFILE, "--rollback"], "the profile is as it was");
    const now = currentGeneration();
    // The declaration the generation was built from goes back with it, so the next switch builds what is running.
    const dir = definitionDir(config);
    const restored = putCarriedBack(dir, { onlyMissing: false });
    const put =
        restored.length === 0
            ? "it carries no declaration, so the one in place was left as it is"
            : `its ${restored.join(", ")} ${restored.length === 1 ? "is" : "are"} back in ${dir}`;
    process.stdout.write(`Rolled back from generation ${before} to ${now ?? "?"}; ${put}.\n`);
};

// A store whose volume this container lacks is listed as that, never as packages waiting for a switch: a switch there
// would build a second store.
const list = (config) => {
    recoverDefinition(definitionDir(config));
    const { attrs } = readDeclared(definitionDir(config));
    const place = storePlace();
    const detached = place.kind === "detached";
    const generation = detached ? undefined : currentGeneration();
    const live = generation === undefined ? undefined : carriedPackages(PROFILE);
    const profile = detached ? "in that volume" : generation === undefined ? "none yet" : `${PROFILE}, generation ${generation}`;
    process.stdout.write(
        detached
            ? `Store: not mounted here. ${detachedStore(place.volume).replace(/^t/, "T")}\nProfile: ${profile}. Declared in ${join(definitionDir(config), "packages.nix")}:\n`
            : `Store: ${storeKind(place) ?? "not mounted here"}. Profile: ${profile}. Declared in ${join(definitionDir(config), "packages.nix")}:\n`,
    );
    if (attrs.length === 0) {
        process.stdout.write("  nothing yet: `environment nix add <attr>` declares a package and builds the profile.\n");
    }
    const width = Math.max(0, ...attrs.map((attr) => attr.length));
    for (const attr of attrs) {
        const state = detached
            ? "declared; built in the store volume, which this container does not mount"
            : live?.includes(attr) === true
              ? "in the profile"
              : "declared, not built yet: `environment nix switch`";
        process.stdout.write(`  ${attr.padEnd(width)}  ${state}\n`);
    }
    for (const attr of (live ?? []).filter((built) => !attrs.includes(built))) {
        process.stdout.write(`  ${attr.padEnd(width)}  in the profile, no longer declared: \`environment nix switch\` takes it out\n`);
    }
};

const generations = async () => {
    refuseDetached();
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

// Mutations run one at a time across the sandbox: two agents adding at once would each rewrite the list and race on the
// profile. The command runs again under flock(1) and the second waits for the first.
const MUTATING = new Set(["add", "remove", "switch", "rollback", "suggest", "restore", "clean"]);

// NIX BEFORE THE OVERLAY. `environment propose <tool>` asks this first (bin/environment): the nixpkgs package named like
// the tool, at the workspace's pinned nixpkgs, as "<attr>\t<version>\t<description>" on stdout and exit 0; exit 1 where
// nixpkgs has none, the name is one only the image can carry, or this sandbox has no store to put it in (a container
// from before ic mounted the Nix volume), and the overlay is then the way, as before. It may install Nix into the store
// the first time (as `add` would) and fetch nixpkgs once; both stay for the `add` that follows. A name nixpkgs lacks is
// the answer asked for, not an error, so Nix's own words for it are kept back (on 2026-12-09 its "does not provide
// attribute … Did you mean nix-run?" reached the terminal ahead of propose's answer); an evaluation that fails any other
// way ends in one line on stdout and exit 2, which propose shows before going on to the overlay.
// Names whose nixpkgs package is not what a sandbox asking for them needs: a container engine or a GPU stack needs the
// image (its daemon, its privileges, the host driver), not a CLI on PATH.
const OVERLAY_ONLY = /^(docker|podman|containerd|nvidia|cuda|rocm|systemd|vulkan)/i;
const suggest = async (config, tool) => {
    const attr = attrOf(String(tool ?? "").toLowerCase());
    if (attr === undefined || OVERLAY_ONLY.test(attr) || !storeAvailable()) {
        process.exit(1);
    }
    const dir = await prepared(config);
    const apply = 'p: { version = p.version or ""; description = p.meta.description or ""; }';
    const found = await run(join(NIX_BIN, "nix"), ["eval", "--json", "--inputs-from", `path:${dir}`, `nixpkgs#${attr}`, "--apply", apply], {
        capture: true,
        quiet: true,
    });
    if (found.code !== 0) {
        if (/does not provide attribute/.test(found.tail)) {
            process.exit(1);
        }
        // Nix's last `error:` line is the cause; without one (no nix to start), the last thing said.
        const said = found.tail.trim().split("\n");
        const cause = said.findLast((line) => /^\s*error: \S/.test(line)) ?? said.at(-1);
        return die(`nixpkgs#${attr}: ${cause?.trim() || `nix eval ended with exit ${found.code}`}`);
    }
    let answer;
    try {
        answer = JSON.parse(found.out);
    } catch {
        // an answer that is not the JSON asked for is no package to offer; the overlay stays the way.
        answer = undefined;
    }
    if (answer === undefined) {
        process.exit(1);
    }
    process.stdout.write(`${attr}\t${answer.version ?? ""}\t${answer.description ?? ""}\n`);
};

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
        return bootCommand(config);
    }
    if (!["add", "remove", "switch", "rollback", "list", "generations", "suggest", "restore", "clean"].includes(verb)) {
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
        case "suggest":
            return suggest(config, rest[0]);
        case "restore":
            return restore(config);
        case "clean":
            return clean();
        default:
            return generations();
    }
};
