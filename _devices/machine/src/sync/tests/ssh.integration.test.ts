import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { STATE_DIR, WORKSPACE_ROOT } from "@intentic/constants";

import { stateCopySpec } from "../changes/state-copy.js";
import type { Pairing } from "../config.js";
import { convergePlan, type LiveSession, mutagenCreateArgs, sameEnds, sessionSpec, surplusSessions, type SyncSessionSpec } from "../mutagen.js";
import { IGNORES, mutagenSshPath, pairingSshConfig, PROJECT_IGNORES, resolvedEndpoint, sshAlias, sshConfigBlock, STATE_COPY_IGNORES, stripManagedIncludes } from "../ssh.js";
import { syncSshPort } from "../tunnel.js";

// Every sandbox's transport answers on 127.0.0.1: known_hosts keyed by anything but the literal alias (ssh expands no
// %-token there) reads a second sandbox's host key as the first one's changed, which ssh refuses.
describe("sshConfigBlock", () => {
    it("points at this machine's own transport port, keyed by the alias, with paths OpenSSH reads on Windows too", () => {
        const block = sshConfigBlock({
            alias: "intentic-sync-x",
            port: 24567,
            identityFile: "C:\\Users\\First Last\\id_ed25519",
            knownHostsFile: "/home/u/known_hosts",
        });
        for (const line of ["Host intentic-sync-x", "HostName 127.0.0.1", "Port 24567", "HostKeyAlias intentic-sync-x", 'IdentityFile "C:/Users/First Last/id_ed25519"', "IdentitiesOnly yes", 'UserKnownHostsFile "/home/u/known_hosts"']) {
            expect(block).toContain(line);
        }
    });
});

// On Windows, Mutagen's bundled Cygwin ssh doesn't treat "C:/Users/..." as absolute; it anchors it under ~/.ssh
// where the include matches nothing and silently reads no config. A relative name is the one spelling every build
// resolves alike.
// Regenerated from the full pairing list, not overwritten, so other paired sandboxes' aliases survive.
describe("pairingSshConfig", () => {
    const pairings = [{ sandboxId: "sandbox-0738cd6b5027.intentic.dev" }, { sandboxId: "sandbox-bce57bb9fe3b.intentic.dev" }];

    it("emits a Host block for every paired sandbox, each on its own transport port, and nothing when none is paired", () => {
        const fragment = pairingSshConfig(pairings);
        for (const { sandboxId } of pairings) {
            expect(fragment).toContain(`Host ${sshAlias(sandboxId)}`);
            expect(fragment).toContain(`Port ${syncSshPort(sandboxId)}`);
        }
        expect(pairingSshConfig([])).toBe("");
    });

    // A pairing reached through Docker rides no ssh, so it gets no alias: one would be a door to a listener never bound.
    it("leaves out a pairing reached through Docker", () => {
        const fragment = pairingSshConfig([...pairings, { sandboxId: "sandbox-local", transport: "docker", container: "intentic-sandbox-sandbox-local" }]);
        expect(fragment.match(/^Host /gm)).toHaveLength(2);
        expect(fragment).not.toContain(sshAlias("sandbox-local"));
    });
});

describe("the managed ssh-config include", () => {
    it("strips every spelling we have ever written, so re-running setup cannot leave two", () => {
        const user = [
            `Include "C:/Users/First Last/.intentic/sync/ssh_config"`,
            "Include /home/u/.intentic/sync/ssh_config",
            // The standalone sync agent's spelling; its file carries Host blocks for the same aliases, and whichever
            // include
            // ssh reads first wins.
            "Include intentic-sync.conf",
            "Include intentic-machine.conf",
            "Host build-box",
            "    HostName 10.0.0.4",
        ].join("\n");
        expect(stripManagedIncludes(user)).toBe("Host build-box\n    HostName 10.0.0.4");
    });

    it("leaves the user's own includes and hosts alone", () => {
        const user = ["Include ~/.ssh/work.conf", "Include /etc/ssh/company", "Host intentic-sync-decoy", "    HostName decoy"].join("\n");
        expect(stripManagedIncludes(user)).toBe(user);
    });
});

describe("mutagenSshPath", () => {
    it("honours MUTAGEN_SSH_PATH, which overrides the search on every platform", async () => {
        const dir = await mkdtemp(join(tmpdir(), "intentic-ssh-"));
        await writeFile(join(dir, "ssh"), "");
        expect(mutagenSshPath("linux", dir)).toBe(join(dir, "ssh"));
        expect(mutagenSshPath("linux", join(dir, "nothing-here"))).toBe("ssh");
    });
});

// `ssh -G` is ground truth for whether that client read our block; one that missed the include echoes the alias back as
// the hostname, on the default port.
test("resolvedEndpoint reads the HostName and Port out of `ssh -G`", () => {
    expect(resolvedEndpoint("host intentic-sync-x\nuser root\nhostname 127.0.0.1\nport 24567\n")).toEqual({ hostname: "127.0.0.1", port: 24567 });
});

const spec: SyncSessionSpec & { readonly pollSeconds: number } = {
    name: "intentic-x",
    localDir: "/home/u/proj",
    remote: { kind: "ssh", alias: "intentic-sync-x" },
    remoteDir: WORKSPACE_ROOT,
    mode: "two-way-safe",
    ignores: IGNORES,
    from: "local",
    symlinks: "portable",
    pollSeconds: 2,
};

// The same pairing on a Windows PC without Developer Mode, which cannot create a link (symlinks.ts).
const linkless: SyncSessionSpec = { ...spec, symlinks: "ignore" };

// The copy of the sandbox's own state; every assertion below tests one thing: this runs alpha→beta downhill, and a
// reversed pair would silently overwrite the sandbox's live state with the laptop's.
const stateCopy: SyncSessionSpec = {
    name: "intentic-x-state",
    localDir: "/home/u/proj/.intentic",
    remote: { kind: "ssh", alias: "intentic-sync-x" },
    remoteDir: `${WORKSPACE_ROOT}/.intentic`,
    mode: "one-way-replica",
    ignores: STATE_COPY_IGNORES,
    from: "sandbox",
    symlinks: "portable",
};

describe("mutagenCreateArgs", () => {
    // The mode, the poll and the links are pinned even where they are Mutagen's defaults: a user's global config must not
    // flip a session to a clobbering mode. Only the sandbox side is forced to poll, on its timer and on nothing else.
    it("pins the conflict mode, the links and the sandbox's poll, passes our ignores, and orders local→remote", () => {
        const args = mutagenCreateArgs(spec, false);
        const flag = (name: string, of: readonly string[] = args): string | undefined => of[of.indexOf(name) + 1];
        expect(flag("--sync-mode")).toBe("two-way-safe");
        expect(flag("--symlink-mode")).toBe("portable");
        expect(flag("--symlink-mode", mutagenCreateArgs(linkless, false))).toBe("ignore");
        expect(flag("--watch-mode-beta")).toBe("force-poll");
        expect(args).not.toContain("--watch-mode-alpha");
        expect(args.filter((_, at) => args[at - 1] === "--ignore")).toEqual([...IGNORES]);
        expect(args.slice(-2)).toEqual(["/home/u/proj", "intentic-sync-x:/work"]);
    });

    // TWO DIRECTORIES SHARE THE NAME `.intentic`, and only one of them is the sandbox's: a REPOSITORY's is committed
    // content, and left out its tracked files read as deleted in the clone for good. `.git` in every shape and at every
    // level is the bridge's, and private env files stay where they were written.
    it("leaves out the workspace's state dir at the root alone, .git at every level, and machine-local env files", () => {
        expect(IGNORES).toEqual(expect.arrayContaining([".git", `/${STATE_DIR}`]));
        expect(IGNORES).not.toContain(STATE_DIR);
        for (const list of [IGNORES, PROJECT_IGNORES]) {
            expect(list.filter((pattern) => pattern.startsWith(".env"))).toEqual([".env", ".env.local", ".env.*.local"]);
        }
    });

    it("runs the state copy one-way from the SANDBOX, whose state the laptop's copy can never overwrite, watching neither end", () => {
        const args = mutagenCreateArgs(stateCopy, true);
        expect(args[args.indexOf("--sync-mode") + 1]).toBe("one-way-replica");
        expect(args.filter((arg) => arg.includes("watch"))).toEqual(["--watch-mode", "no-watch"]);
        expect(args).toContain("--paused");
        // Alpha is the source in a one-way session, and alpha is the first positional.
        expect(args.slice(-2)).toEqual([`intentic-sync-x:${WORKSPACE_ROOT}/.intentic`, "/home/u/proj/.intentic"]);
    });

    // Rebuildable bulk and credentials stay in the sandbox; everything a person wrote or that happened comes down, the
    // ownership records beside the control tokens included.
    it("leaves credentials and rebuildable bulk out of the state copy", () => {
        expect([...STATE_COPY_IGNORES].toSorted()).toEqual([
            "!/records/artifacts/attachments",
            "/identity/control-tokens.json",
            "/local",
            "/records/artifacts/*",
            "/records/camera",
            "/secrets",
        ]);
    });
});

// Mutagen freezes config at `sync create`; an upgrade only reaches an existing pairing if drift is noticed and the
// session recreated. This is what notices.
describe("convergePlan", () => {
    const matching = {
        alpha: { path: "/home/u/proj" },
        beta: { host: "intentic-sync-x", path: WORKSPACE_ROOT, watch: { mode: "force-poll", pollingInterval: spec.pollSeconds } },
        ignore: { paths: [...IGNORES] },
    };
    const watching = (watch: LiveSession["watch"]): LiveSession => ({ ...matching, beta: { ...matching.beta, ...(watch === undefined ? {} : { watch }) } });

    // WHAT A NAME MAY HOLD IS ONE SESSION: two synchronizers over one pair of roots flag each other's writes as conflicts.
    it("creates when there is none, keeps exactly one that matches, and replaces duplicates of it", () => {
        expect([convergePlan([], spec), convergePlan([matching], spec), convergePlan([matching, matching], spec)]).toEqual(["create", "keep", "replace"]);
    });

    // An interval bounds nothing unless the poll is forced: Mutagen's default there also rescans on every write.
    it.each<[string, LiveSession]>([
        ["VCS ignores on", { ...matching, ignore: { paths: [...IGNORES], vcs: true } }],
        ["one ignore more", { ...matching, ignore: { paths: [...IGNORES, ".pnpm-store"] } }],
        ["one ignore fewer", { ...matching, ignore: { paths: IGNORES.filter((pattern) => pattern !== ".git") } }],
        ["reordered ignores", { ...matching, ignore: { paths: IGNORES.toReversed() } }],
        ["links left out", { ...matching, symlink: { mode: "ignore" } }],
        ["another folder", { ...matching, alpha: { path: "/home/u/elsewhere" } }],
        ["another remote folder", { ...matching, beta: { ...matching.beta, path: "/old" } }],
        ["another interval", watching({ mode: "force-poll", pollingInterval: 10 })],
        ["a poll that is not forced", watching({ pollingInterval: 2 })],
        ["no pinned interval", { ...matching, beta: { host: "intentic-sync-x", path: WORKSPACE_ROOT } }],
    ])("replaces a session with %s", (_what, live) => {
        expect(convergePlan([live], spec)).toBe("replace");
    });

    // Every session made before the mode was pinned carries none, which Mutagen reads as portable: reading it as drift
    // would recreate every paired device's sessions at once. A PC that cannot create links is recreated to leave them out.
    it("reads a session with no symlink mode as the portable one it is, which a device without links replaces", () => {
        expect(convergePlan([{ ...matching, symlink: {} }], spec)).toBe("keep");
        expect(convergePlan([matching], linkless)).toBe("replace");
        expect(convergePlan([{ ...matching, symlink: { mode: "ignore" } }], linkless)).toBe("keep");
    });

    // One an older agent made scans the sandbox by itself, on its interval and on every reconnect.
    it("replaces a state copy that watches or scans either end by itself", () => {
        const older = (watch: LiveSession["watch"]): LiveSession => ({
            mode: "one-way-replica",
            alpha: { host: "intentic-sync-x", path: `${WORKSPACE_ROOT}/.intentic`, ...(watch === undefined ? {} : { watch }) },
            beta: { path: "/home/u/proj/.intentic" },
            ignore: { paths: [...STATE_COPY_IGNORES] },
        });
        expect(convergePlan([older({ mode: "force-poll", pollingInterval: 600 })], stateCopy)).toBe("replace");
        expect(convergePlan([older({ mode: "no-watch" })], stateCopy)).toBe("replace");
        expect(convergePlan([{ ...older(undefined), watch: { mode: "no-watch" } }], stateCopy)).toBe("keep");
    });

    // Mutagen's own watch settings for the whole session stand where an end carries none.
    it("falls back to the session's own watch settings", () => {
        expect(convergePlan([{ ...matching, beta: { host: "intentic-sync-x", path: WORKSPACE_ROOT }, watch: { mode: "force-poll", pollingInterval: 2 } }], spec)).toBe("keep");
    });
});

// THE DUPLICATES ARE RETIRED ONE BY ONE, NOT REPLACED AS A SET: a replacement waits for a settled pair of roots, which two
// synchronizers on one folder never are. The oldest, first in Mutagen's listing, keeps its record of what the ends agreed on.
test("surplusSessions names every session but the first, and none it cannot tell apart from the one kept", () => {
    const session = (identifier?: string): LiveSession => ({ alpha: {}, beta: {}, ignore: {}, ...(identifier === undefined ? {} : { identifier }) });
    expect(surplusSessions([session("sync_oldest"), session("sync_second"), session("sync_third")])).toEqual(["sync_second", "sync_third"]);
    expect(surplusSessions([session("sync_oldest"), session()])).toEqual([]);
});

// A PROJECT PAIRING syncs the owner's own folder into its own folder under /work: none of the workspace root's
// shields apply, and a moved remote folder is a new pair of ends.
describe("a project pairing's sessions", () => {
    const workspace: Pairing & { readonly localDir: string } = {
        sandboxUrl: "https://x.example.dev/",
        sandboxId: "x",
        mode: "sync",
        localDir: "/home/u/proj",
    };
    const project: Pairing & { readonly localDir: string } = {
        ...workspace,
        localDir: "/home/u/code/my-app",
        remoteDir: `${WORKSPACE_ROOT}/my-app`,
        project: true,
    };
    const projectSpec = sessionSpec(project, "portable");

    it("syncs the project folder rather than /work, copy-first, under the pairing's own name", () => {
        expect(projectSpec).toEqual({
            name: "intentic-x",
            localDir: "/home/u/code/my-app",
            remote: { kind: "ssh", alias: "intentic-sync-x" },
            remoteDir: "/work/my-app",
            mode: "one-way-safe",
            ignores: PROJECT_IGNORES,
            from: "local",
            symlinks: "portable",
            pollSeconds: 2,
        });
        expect(mutagenCreateArgs(projectSpec, false).slice(-2)).toEqual(["/home/u/code/my-app", "intentic-sync-x:/work/my-app"]);
    });

    it("syncs a workspace pairing with /work, and the state copy from beside it", () => {
        expect(sessionSpec(workspace, "portable")).toEqual(spec);
        expect(stateCopySpec(workspace, "portable")).toEqual(stateCopy);
    });

    // Drift is what brings a session to a new remote folder, and it is a new pair of ends: the residue sweep before the
    // replacement reads absence as deletion only against the folder it has been syncing with.
    it("reads a session still syncing /work as drifted, with ends of its own", () => {
        const onWorkspace = {
            alpha: { path: "/home/u/code/my-app" },
            beta: { host: "intentic-sync-x", path: WORKSPACE_ROOT },
            ignore: { paths: [...PROJECT_IGNORES] },
        };
        expect(sameEnds(onWorkspace, projectSpec)).toBe(false);
        expect(convergePlan([onWorkspace], projectSpec)).toBe("replace");
        const moved = { ...onWorkspace, mode: "one-way-safe", beta: { host: "intentic-sync-x", path: "/work/my-app", watch: { mode: "force-poll", pollingInterval: 2 } } };
        expect(convergePlan([moved], projectSpec)).toBe("keep");
        expect(sameEnds(moved, projectSpec)).toBe(true);
    });

    // A project whose sandbox runs on this machine's own engine is reached through Docker (endpoint.ts): the same session,
    // made with a docker:// URL, and a session made over ssh is a different pair of ends from it.
    const throughDocker = sessionSpec({ ...project, transport: "docker", container: "intentic-sandbox-sandbox-x" }, "portable");

    it("makes a docker pairing's session with a docker:// URL and every other rule of the ssh one", () => {
        expect(throughDocker).toEqual({ ...projectSpec, remote: { kind: "docker", container: "intentic-sandbox-sandbox-x" } });
        expect(mutagenCreateArgs(throughDocker, false).slice(-2)).toEqual(["/home/u/code/my-app", "docker://intentic-sandbox-sandbox-x/work/my-app"]);
        expect(mutagenCreateArgs(throughDocker, false).slice(0, -1)).toEqual(mutagenCreateArgs(projectSpec, false).slice(0, -1));
    });

    it("reads a session made over ssh as drifted once the pairing reaches its sandbox through Docker, and the other way round", () => {
        const overSsh = {
            mode: "one-way-safe",
            alpha: { protocol: "local", path: "/home/u/code/my-app" },
            beta: { protocol: "ssh", host: "intentic-sync-x", path: "/work/my-app", watch: { mode: "force-poll", pollingInterval: 2 } },
            ignore: { paths: [...PROJECT_IGNORES] },
        };
        const overDocker = { ...overSsh, beta: { ...overSsh.beta, protocol: "docker", host: "intentic-sandbox-sandbox-x" } };
        expect(sameEnds(overSsh, throughDocker)).toBe(false);
        expect(convergePlan([overSsh], throughDocker)).toBe("replace");
        expect(convergePlan([overDocker], throughDocker)).toBe("keep");
        expect(sameEnds(overDocker, projectSpec)).toBe(false);
        // Mutagen prints the protocol; an end read without one is the ssh every earlier session was made over.
        expect(sameEnds({ alpha: { path: "/home/u/code/my-app" }, beta: { host: "intentic-sync-x", path: "/work/my-app" } }, projectSpec)).toBe(true);
    });
});
