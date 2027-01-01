import { spawnSync } from "node:child_process";
import { createHmac } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { undefinedIfMissing } from "@intentic/base/errors";
import { readTextIfExists, writeFileAtomic } from "@intentic/base/fs";
import { runBounded } from "@intentic/base/process";
import { withManagedInclude, withoutManagedIncludes } from "@intentic/base/ssh-config";
import { REFERENCE_DIR, STATE_DIR } from "@intentic/constants";
import { homeDir, type Log, writeSecretFile } from "@intentic/local-agent";
import { SshHostKeySchema } from "@intentic/sandbox-contract/schemas/devices";
import { IGNORES } from "@intentic/sandbox-contract/sync/workspace-sync-ignores";
import { STATE_GROUPS, stateGroupPaths, UNBACKED_STATE_PATHS } from "@intentic/sandbox-contract/state/workspace-state";
import { baseDir } from "../config.js";
import {
    isProjectPairing,
    knownHostsPath,
    type Pairing,
    pairingTransport,
    sshConfigName,
    sshConfigPath,
    sshDir,
    sshKeyPath,
    userSshConfigPath,
} from "./config.js";
import { keyComment } from "./environment.js";
import { readRepoIgnores } from "./ignores/repo-ignores.js";
import { runProcess } from "./exec.js";
import { syncSshPort, syncSshPorts } from "./tunnel.js";

// Mutagen's two-way ignore set, frozen into every session at its creation: changing it replaces every session this agent
// holds, each from a settled state (mutagen.ts readyForReplacement). It lives in sandbox-contract, beside the matcher the
// sandbox's change signal filters by, so both ends read one list.
export { IGNORES };

// The two entries in IGNORES that describe the WORKSPACE root rather than any folder: a project pairing syncs one folder
// under it, whose own `.intentic/` (a repository's committed config) and `refs/` are ordinary content of that project.
const WORKSPACE_ROOT_ONLY: ReadonlySet<string> = new Set([`/${STATE_DIR}`, `/${REFERENCE_DIR}`]);

export const PROJECT_IGNORES: readonly string[] = IGNORES.filter((pattern) => !WORKSPACE_ROOT_ONLY.has(pattern));

// The ignore list a pairing's workspace session is created with: the built-in one, then what the repositories in its
// folder ask to leave out (repo-ignores.ts), read from this device's copy on every call so an edit reaches the session
// at the watcher's next pass. A pairing with no folder yet has only the built-in list.
export const ignoresFor = (pairing: Pick<Pairing, "project" | "localDir">, repoPatterns?: readonly string[]): readonly string[] => {
    const builtIn = isProjectPairing(pairing) ? PROJECT_IGNORES : IGNORES;
    if (pairing.localDir === undefined) {
        return builtIn;
    }
    const repos = repoPatterns ?? readRepoIgnores(pairing.localDir, isProjectPairing(pairing)).patterns;
    return repos.length === 0 ? builtIn : [...builtIn, ...repos];
};

// Whether a pattern is one of this agent's own, as opposed to one a repository asked for: only these name build output
// a build puts back, which is all residue.ts may ever delete.
const BUILT_IN: ReadonlySet<string> = new Set(IGNORES);
export const isBuiltInIgnore = (pattern: string): boolean => BUILT_IN.has(pattern);

// What the copy of the state dir leaves out (changes/state-copy.ts); the workspace session excludes the dir wholesale.
// Patterns are anchored, not depth-matched; a group collapses to a folder only when wholly excluded.
const anchored = (path: string): string => {
    const tail = path.slice(`${STATE_DIR}/`.length).replace(/\/$/, "");
    return `/${tail.endsWith(".") ? `${tail}*` : tail}`;
};

// (2026-11-15) An excluded folder that holds a copied one (the artifacts and their attachments) is excluded child by
// child and the kept one taken back: `/x/*` then `!/x/kept`. Mutagen never looks inside an ignored folder, so a `!` under
// a bare `/x` would keep nothing. An excluded folder inside another one already is left to it.
const isUnder = (path: string, folder: string): boolean => folder.endsWith("/") && path !== folder && path.startsWith(folder);

const excludedPatterns = (inGroup: readonly string[], excluded: readonly string[]): string[] =>
    excluded.flatMap((path) => {
        if (excluded.some((outer) => isUnder(path, outer))) {
            return [];
        }
        const kept = inGroup.filter((inner) => isUnder(inner, path) && !excluded.includes(inner));
        if (kept.some((inner) => inner.slice(path.length).replace(/\/$/, "").includes("/"))) {
            throw new Error(`state copy ignores: ${path} keeps a folder more than one level down, which one \`!\` cannot take back`);
        }
        return kept.length === 0 ? [anchored(path)] : [`${anchored(path)}/*`, ...kept.map((inner) => `!${anchored(inner)}`)];
    });

export const STATE_COPY_IGNORES: readonly string[] = STATE_GROUPS.flatMap((group) => {
    const inGroup = stateGroupPaths(group);
    const excluded = inGroup.filter((path) => UNBACKED_STATE_PATHS.includes(path));
    if (excluded.length === 0) {
        return [];
    }
    return excluded.length === inGroup.length ? [`/${group}`] : excludedPatterns(inGroup, excluded);
});

// A sandbox id safe for an ssh-config alias / Mutagen session name (letters, digits, dashes).
export const sanitizeId = (raw: string): string => raw.replace(/[^a-zA-Z0-9]+/g, "-").replace(/^-+|-+$/g, "");

export const sshAlias = (sandboxId: string): string => `intentic-sync-${sanitizeId(sandboxId)}`;

// OpenSSH parses config paths POSIX-style; backslashes are escapes, so Windows paths must use "/". Cygwin-based
// clients take that mixed spelling verbatim too.
const slashPath = (path: string): string => path.replaceAll("\\", "/");

// The ssh-config stanza Mutagen's ssh uses: a loopback address, since the transport is a listener this agent runs
// (tunnel.ts). The isolated known_hosts matters more here, since every sandbox now shares 127.0.0.1 at a different
// port.
export const sshConfigBlock = (args: {
    readonly alias: string;
    readonly port: number;
    readonly identityFile: string;
    readonly knownHostsFile: string;
}): string =>
    [
        `Host ${args.alias}`,
        "    HostName 127.0.0.1",
        `    Port ${args.port}`,
        "    User root",
        // Paths are quoted: Windows profile paths often contain spaces (C:\Users\First Last\…).
        `    IdentityFile "${slashPath(args.identityFile)}"`,
        "    IdentitiesOnly yes",
        `    UserKnownHostsFile "${slashPath(args.knownHostsFile)}"`,
        "    StrictHostKeyChecking accept-new",
        // Written literally: ssh does not expand %-tokens in HostKeyAlias, so `%h` would be the literal string every
        // sandbox shares, and the second one to connect gets REMOTE HOST IDENTIFICATION HAS CHANGED.
        `    HostKeyAlias ${args.alias}`,
        "",
    ].join("\n");

/* THE HOST KEY A SANDBOX PRESENTS, which `accept-new` above records once and then refuses ever to see change. A sandbox
   set up again (another container, restored elsewhere, its /history lost) presents a new key under the same alias, and
   sync to it failed for good with REMOTE HOST IDENTIFICATION HAS CHANGED. Enrolling again is the owner saying this is
   the same sandbox, so enrollment replaces what known_hosts holds for the alias: with the key the enrollment handed
   over when it carries one, or with nothing, for `accept-new` to record the key the sandbox presents next. Outside an
   enrollment a changed key is still refused. */

// A key line as the enrollment may carry it (SshHostKeySchema): its type and base64 body, nothing else.
export const hostKeyOf = (value: string | undefined): string | undefined => SshHostKeySchema.safeParse(value?.trim()).data;

// Whether one host pattern of a known_hosts line names any of `names`: written plainly, or hashed (`|1|salt|hash`,
// which Debian and Ubuntu write by default through HashKnownHosts).
const namesHost = (pattern: string, names: readonly string[]): boolean => {
    if (!pattern.startsWith("|1|")) {
        return names.includes(pattern);
    }
    const [, , salt, hash] = pattern.split("|");
    return (
        salt !== undefined &&
        hash !== undefined &&
        names.some((name) => createHmac("sha1", Buffer.from(salt, "base64")).update(name).digest("base64") === hash)
    );
};

// known_hosts with every entry for `alias` gone (ssh records it bare, since HostKeyAlias replaces host and port alike,
// and `[alias]:port` is how a non-default port is written without it), and `hostKey` pinned in their place when there is
// one. Every other line, comments and markers included, is kept as it was.
export const knownHostsFor = (current: string, alias: string, port: number, hostKey: string | undefined): string => {
    const names = [alias, `[${alias}]:${port}`];
    const kept = current.split(/\r?\n/).filter((line) => {
        const fields = line.trim().split(/\s+/);
        const hosts = fields[0]?.startsWith("@") === true ? fields[1] : fields[0];
        return hosts === undefined || hosts === "" || hosts.startsWith("#") || !hosts.split(",").some((pattern) => namesHost(pattern, names));
    });
    while (kept.at(-1) === "") {
        kept.pop();
    }
    return [...kept, ...(hostKey === undefined ? [] : [`${alias} ${hostKey}`])].map((line) => `${line}\n`).join("");
};

// Every entry for an alias gone from this agent's known_hosts, under every port it was ever bound to: what retiring a
// pairing leaves of its sandbox there (retire.ts). A file that is not there has nothing to strip.
export const forgetKnownHost = async (sandboxId: string): Promise<void> => {
    const current = await readFile(knownHostsPath, "utf8").catch(undefinedIfMissing);
    if (current === undefined) {
        return;
    }
    const alias = sshAlias(sandboxId);
    const next = syncSshPorts(sandboxId).reduce((kept, port) => knownHostsFor(kept, alias, port, undefined), current);
    if (next !== current) {
        await writeSecretFile(knownHostsPath, baseDir, next);
    }
};

// The enrollment's half: this alias's entries replaced in this agent's own known_hosts (never the user's).
export const replaceKnownHost = async (alias: string, port: number, hostKey: string | undefined): Promise<void> => {
    const current = (await readFile(knownHostsPath, "utf8").catch(undefinedIfMissing)) ?? "";
    const next = knownHostsFor(current, alias, port, hostKey);
    if (next !== current) {
        await writeSecretFile(knownHostsPath, baseDir, next);
    }
};

// Relative on purpose: OpenSSH anchors a relative include at ~/.ssh in every build, but an absolute Windows path
// is recognized only by Microsoft's client, not the Cygwin-based ones Mutagen tries first, which then silently include
// nothing.
export const INCLUDE_MARKER = `Include ${sshConfigName}`;

// Every include spelling this agent has ever written, stripped rather than left alone: an old file's Host blocks
// share this agent's aliases, and whichever include ssh reads first wins.
const MANAGED_INCLUDE = /^(?:intentic-machine\.conf|intentic-sync\.conf|.*[/\\]\.intentic[/\\]sync[/\\]ssh_config)$/;
const isManagedInclude = (path: string): boolean => MANAGED_INCLUDE.test(path);

export const stripManagedIncludes = (config: string): string => withoutManagedIncludes(config, isManagedInclude);

// A local ssh call that reads config or writes a key: it answers in milliseconds, and past this it is stuck.
const SSH_CALL_TIMEOUT_MS = 30_000;

// Generate the ed25519 keypair on first setup; return the public key line to enroll on the daemon.
export const ensureSshKey = async (): Promise<string> => {
    await mkdir(baseDir, { recursive: true });
    const pub = `${sshKeyPath}.pub`;
    // Only an absent key is generated: ssh-keygen over an unreadable one replaces the key its enrollments trust.
    const existing = await readFile(pub, "utf8").catch(undefinedIfMissing);
    if (existing !== undefined) {
        return existing.trim();
    }
    // This machine's name and which environment of it this is (environment.ts `keyComment`), one authorized_keys token;
    // the daemon shows it as the "Syncing from X" label. Only a new key: an existing one keeps its comment.
    const comment = keyComment();
    // Left blocking and on the terminal: ssh-keygen starts nothing of its own, so its own timeout ends all of it.
    const result = spawnSync("ssh-keygen", ["-t", "ed25519", "-N", "", "-C", comment, "-f", sshKeyPath], {
        stdio: "inherit",
        timeout: SSH_CALL_TIMEOUT_MS,
    });
    if (result.status !== 0) {
        throw new Error("ssh-keygen failed: is an OpenSSH client installed?");
    }
    return (await readFile(pub, "utf8")).trim();
};

// One Host block per pairing, regenerated from the full list rather than appended, so adding or dropping a
// sandbox can't duplicate or strip a sibling's block. A pairing reached through Docker (endpoint.ts) gets none: nothing
// of it rides ssh, so an alias for it would only be a door to a listener this agent never binds. The alias is the
// sandbox's.
export const pairingSshConfig = (pairings: readonly Pick<Pairing, "sandboxId" | "transport" | "container">[]): string =>
    [...new Set(pairings.filter((pairing) => pairingTransport(pairing) === "ssh").map((pairing) => pairing.sandboxId))]
        .map((sandboxId) =>
            sshConfigBlock({
                alias: sshAlias(sandboxId),
                port: syncSshPort(sandboxId),
                identityFile: sshKeyPath,
                knownHostsFile: knownHostsPath,
            }),
        )
        .join("\n");

// Writes the managed fragment and makes the user's config include it, so ssh resolves every paired alias. Never
// edits their host entries; the include line is rewritten from scratch so no earlier spelling lingers.
export const writeManagedSshConfig = async (fragment: string): Promise<void> => {
    await mkdir(sshDir, { recursive: true, mode: 0o700 });
    await writeFile(sshConfigPath, fragment, { mode: 0o600 });
    // Only an absent config starts empty: the rename below replaces the file, and one that could not be read is the user's.
    const current = (await readFile(userSshConfigPath, "utf8").catch(undefinedIfMissing)) ?? "";
    const desired = withManagedInclude(current, INCLUDE_MARKER, isManagedInclude);
    if (desired === current) {
        return;
    }
    // Staged and renamed over: a crash mid-write must never truncate the user's whole ssh config.
    await writeFileAtomic(userSshConfigPath, desired, 0o600);
};

// Undo exactly what writeManagedSshConfig did, our fragment and our include line, nothing else of the user's.
export const removeManagedSshConfig = async (): Promise<void> => {
    await rm(sshConfigPath, { force: true });
    const current = (await readTextIfExists(userSshConfigPath)) ?? "";
    const stripped = stripManagedIncludes(current);
    if (stripped !== current) {
        // Atomic for the same reason as the write above: this is the user's whole ssh config.
        await writeFileAtomic(userSshConfigPath, stripped, 0o600);
    }
};

// Where Mutagen looks for ssh.exe on Windows, in order; PATH is never consulted, so a machine with Git for
// Windows (nearly all of them) runs its Cygwin build. Mirrors Mutagen's own pkg/ssh/ssh_windows.go.
const WINDOWS_SSH_SEARCH_PATHS = [
    "C:\\Program Files\\Git\\usr\\bin",
    "C:\\Program Files (x86)\\Git\\usr\\bin",
    "C:\\msys32\\usr\\bin",
    "C:\\msys64\\usr\\bin",
    "C:\\cygwin\\bin",
    "C:\\cygwin64\\bin",
    "C:\\Windows\\System32\\OpenSSH",
];

// The ssh binary Mutagen will invoke, which on Windows is not just whatever `ssh` means on PATH.
// MUTAGEN_SSH_PATH overrides the search everywhere; plain `ssh` is the fallback guess.
export const mutagenSshPath = (platform: NodeJS.Platform = process.platform, override: string | undefined = process.env["MUTAGEN_SSH_PATH"]): string => {
    const dirs = override === undefined || override === "" ? (platform === "win32" ? WINDOWS_SSH_SEARCH_PATHS : []) : [override];
    return dirs.map((dir) => join(dir, platform === "win32" ? "ssh.exe" : "ssh")).find((candidate) => existsSync(candidate)) ?? "ssh";
};

// What `ssh -G` resolved the alias to; a client that missed the include echoes the alias back as the hostname.
// The port matters too: every transport shares 127.0.0.1, so hostname alone could match a stale block or another
// pairing's stanza.
export const resolvedEndpoint = (sshGOutput: string): { hostname?: string; port?: number } => {
    const host = /^hostname (.+)$/m.exec(sshGOutput)?.[1]?.trim();
    const port = Number(/^port (\d+)$/m.exec(sshGOutput)?.[1]);
    return { ...(host === undefined ? {} : { hostname: host }), ...(Number.isInteger(port) ? { port } : {}) };
};

// Fails here, where the cause is knowable, rather than three layers down in Mutagen as an unreadable "unable to
// receive server magic number" EOF.
// Not blocking, and bounded as a group: `ssh -G` runs the shell commands of any `Match exec` in the owner's own config.
export const assertSshConfigVisible = async (ssh: string, alias: string, expectedPort: number): Promise<void> => {
    const result = await runBounded(ssh, ["-G", alias], { timeoutMs: SSH_CALL_TIMEOUT_MS });
    if (result.spawnError !== undefined) {
        throw new Error(`could not run "${ssh}", the SSH client Mutagen drives the sync transport with: ${result.spawnError.message}`);
    }
    const resolved = resolvedEndpoint(result.stdout.text);
    if (resolved.hostname === "127.0.0.1" && resolved.port === expectedPort) {
        return;
    }
    const expected = `127.0.0.1:${expectedPort}`;
    throw new Error(
        [
            `"${ssh}": the SSH client Mutagen uses, resolves ${alias} to "${resolved.hostname ?? "nothing"}:${resolved.port ?? "?"}" instead of ${expected},`,
            `so it is not reading ${sshConfigPath}, which ${userSshConfigPath} includes. Most often that client resolves`,
            `~ to a home directory other than ${homeDir()}.`,
            ...(result.stderr.text.trim() === "" ? [] : [result.stderr.text.trim()]),
            ...(process.platform === "win32"
                ? [`Point Mutagen at the Windows OpenSSH client and re-run: setx MUTAGEN_SSH_PATH "C:\\Windows\\System32\\OpenSSH"`]
                : []),
        ].join("\n"),
    );
};

// One real connection before Mutagen's, so an auth failure reports in ssh's own words, not another "server magic
// number" error; also settles known_hosts first. Not fatal, only reported: Mutagen retries forever.
export const probeSshTransport = async (ssh: string, alias: string, log: Log): Promise<void> => {
    if (await sshTransportAnswers(ssh, alias)) {
        return;
    }
    log(`A test SSH connection to the sandbox failed, so sync may not start: ${sshProbeReason}`);
};

// Asked before replacing a running session (mutagen.ts): a create against an unreachable sandbox fails, leaving
// no session at all, worse than the drifted one. Kept in a module slot rather than returned, since every caller here is
// synchronous.
let sshProbeReason = "";

// Must stay async: the mirror watcher, one of its callers, itself serves the transport this probe dials, so a
// blocking spawn would fail it against every sandbox, healthy or not.
export const sshTransportAnswers = async (ssh: string, alias: string): Promise<boolean> => {
    const result = await runProcess(ssh, ["-o", "BatchMode=yes", "-o", "ConnectTimeout=20", alias, "true"], { timeoutMs: PROBE_TIMEOUT_MS });
    sshProbeReason = result.stderr.trim();
    return result.status === 0;
};

// Covers what ssh's own ConnectTimeout doesn't: a transport that accepts the TCP dial but never speaks.
const PROBE_TIMEOUT_MS = 30_000;
