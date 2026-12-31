import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { ArrivalItem } from "@intentic/sandbox-contract/state/arrival";
import { panelSession } from "@intentic/sandbox-contract/session-names";
import { defaultGit } from "@intentic/base/git";
import { REFERENCE_DIR } from "@intentic/workspace-ignore";
import { unmaskableSecrets } from "../agent/tools/agent-redaction.js";
import { ensureApprovalsSkill } from "../approvals/approvals-store.js";
import { writeAgentToken } from "../auth/tokens/agent-token.js";
import { DOCKER_PANEL_KEY, localModelPanelKey } from "../ports/panel-keys.js";
import { capabilityCtx } from "../capabilities/capability.js";
import { refreshCliSkills } from "../capabilities/handlers/cli.handler.js";
import { adoptLegacySshKeys, linkSshHosts } from "../capabilities/ssh-hosts.js";
import type { Services } from "../composition.js";
import { ensureProjectRepo } from "../git/remote/project-repo.js";
import { restoreLostGitDirs } from "../git/remote/lost-git-dirs.js";
import { ensureRepoGitDirs } from "../git/remote/repo-git-dirs.js";
import { repairWorkspaceExecutableBits } from "../git/exec-bits/exec-bit-repair.js";
import { restoreLostSubmodules } from "../conversations/land/branch/lost-submodules.js";
import { commitRootBaseline, ensureLocalRootRepo, ensureRootRepo } from "../git/remote/root-repo.js";
import { moveDesiredStateSecrets } from "../secrets/desired-state-secrets.js";
import { projectDirOf } from "../system/project-dir.js";
import { restoreAuthorizedKeys } from "../hosts/enrollment/file-access.js";
import { automationsDocument } from "../automations/automations-store.js";
import { hardwareHere } from "../hosts/hardware-here.js";
import { applyDefinitionItems } from "../definition/apply-definition.js";
import { settlePendingVersions } from "../conversations/land/version-landed.js";
import { sweepArrivals } from "../portability/bundle-arrival.js";
import { parseDefinitionToml } from "../definition/definition.js";
import { sweepStaleExports } from "../portability/exports.js";
import { killStaleManagedSessions } from "../processes/managed-processes.js";
import { killOrphanServiceProcesses } from "../processes/service-processes.js";
import { restorableJobSessions } from "../agent/tools/jobs/background-jobs.js";
import { sparedJails } from "../agent/tools/jobs/jailed/jailed-jobs.js";
import { type SparedJail, sweepEarlierGenerations } from "../system/boot/generation-sweep.js";
import type { ScannedProcess } from "../system/resources/process-scan.js";
import { panePids } from "../terminal/terminal-session.js";
import { prepareTmuxServer, TERMINAL_PATH_FILE } from "../terminal/tmux-server.js";
import { tmuxServers } from "../terminal/servers/tmux-servers.js";
import type { RunnerModeEnv } from "../runners/runner-mode.js";
import { linkClaudeState } from "../sessions/session-store.js";
import { retireSkills } from "../settings/skill-retirement.js";
import { reconcileBakedSkills } from "../settings/skills.js";
import { type OrderedStep, runInOrder } from "./chain/boot-order.js";
import type { BootPhase } from "./boot-phase.js";
import { convergeProjectNote, dropProjectNote } from "./projects/project-note.js";
import { inBackground } from "../system/background-git.js";

// What a step reads: the boot phase, the runner env a definition seed is filtered by, and whether rootRepo created the
// workspace repo this boot, which the baseline commit waits on.
interface BootRun extends BootPhase {
    readonly runnerEnv: RunnerModeEnv | undefined;
    freshRoot: boolean;
}

interface BootChainStep extends OrderedStep {
    readonly label: string;
    // Absent runs on every daemon; a step this daemon skips still reads done.
    readonly when?: (run: BootRun) => boolean;
    readonly run: (run: BootRun) => Promise<unknown>;
    // Logged when `run` rejects, and the chain goes on; a step without one handles its own failures.
    readonly failure?: string;
}

// Kills a previous daemon's panel, agent and job tmux sessions, re-adopting a live dockerd or model server,
// and the terminal of every job an agent kept running for the person (2026-10-05: they were killed at every restart,
// though keeping them is the point of `keep`); the tmux servers are container-wide, so they are the container owner's to
// sweep. Then what an earlier daemon run left running outside tmux (system/boot/generation-sweep.ts).
const sweepStaleSessions = async ({ logger, role, services }: BootRun): Promise<void> => {
    // A server that outlived the last daemon (or that netd started) still hands every new pane netd's sockets.
    for (const server of tmuxServers()) {
        await prepareTmuxServer(logger, { SSH_AUTH_SOCK: services.sshAgent.owner }, TERMINAL_PATH_FILE, server);
    }
    // Terminals closed inside their undo's grace when the last daemon stopped (terminal/ending/terminal-close.ts):
    // armed again, or ended now when due; a closed panel is ended before the adoptions below could take it back.
    await services.terminalCloses.resume();
    // A session that could not be adopted is swept as stale below, so the refusal is said, not dropped.
    const adopted = (key: string): Promise<boolean> =>
        services.processes.adopt(key, {}).catch((error: unknown) => {
            logger.warn({ err: error, key }, "boot: a managed session could not be adopted, so it is swept as stale");
            return false;
        });
    const dockerAlive = await adopted(DOCKER_PANEL_KEY);
    // Killing a live model server discards a loaded model, minutes to reload.
    const capabilities = await services.capabilities.list().catch((error: unknown) => {
        logger.warn({ err: error }, "boot: capabilities could not be listed, so no local model server is spared the stale sweep");
        return [];
    });
    const modelKeys = capabilities.flatMap((capability) => (capability.kind === "localmodel" ? [localModelPanelKey(capability.id)] : []));
    const modelsAlive: string[] = [];
    for (const key of modelKeys) {
        if (await adopted(key)) {
            modelsAlive.push(panelSession(key));
        }
    }
    // Taken back as jobs once the conversations load (agent/tools/jobs/jobs-in-flight.ts), which spares them from
    // then on.
    const kept = await restorableJobSessions();
    if (kept.length > 0) {
        logger.info({ sessions: kept }, "boot: terminals with unfinished background job records are adopted, not swept");
    }
    await killStaleManagedSessions([
        ...(dockerAlive ? [panelSession(DOCKER_PANEL_KEY)] : []),
        ...modelsAlive,
        ...kept,
    ]).catch((error: unknown) =>
        logger.warn({ err: error }, "boot: stale terminal sessions could not all be ended; the generation sweep below is the backstop"),
    );
    // Extension-gateway children of a daemon that died without unwinding hold connections a restore would duplicate.
    await killOrphanServiceProcesses(logger).catch((error: unknown) =>
        logger.warn({ err: error }, "boot: orphaned extension gateways could not all be ended; a restore may meet a duplicate connection"),
    );
    // After the sessions above, so what tmux still holds is exactly what this boot adopted.
    // A jail's jobs are on a tmux server of its own, so the jails that still hold one are named to it: none by a daemon that
    // will not take them back (jobs-in-flight.ts jailedJobsInFlight).
    const jails = (scanned: readonly ScannedProcess[]): Promise<readonly SparedJail[]> =>
        sparedJails(services.config.historyRoot, scanned).catch((error: unknown) => {
            logger.warn({ err: error }, "boot: the background jobs left in jails could not be read, so every jail of an earlier run is ended");
            return [];
        });
    await sweepEarlierGenerations({ logger, panePids: async () => new Set((await panePids()).keys()), ...(role.roots ? { jails } : {}) });
};

// Guarded by a workspace that arrived empty, so a replayed env can never run over real work.
const seedDefinition = async ({ config, logger, services, runnerEnv }: BootRun): Promise<void> => {
    if (!services.workspaceArrivedEmpty) {
        return;
    }
    const definition = parseDefinitionToml(Buffer.from(config.sandbox.definitionSeed, "base64").toString("utf8"));
    // A runner has no owner to reconnect a capability or fill a secret, and its repos arrive through the parent's git sync.
    const pick = runnerEnv !== undefined ? (item: ArrivalItem): boolean => item.group === "settings" : (): boolean => true;
    const report = await applyDefinitionItems(services, definition, pick, { automations: automationsDocument }, await hardwareHere(services));
    logger.info({ report }, "sandbox definition seeded; its needsAction list is the owner's arrival checklist");
};

// The approvals skill, the baked-tool skills settings name and the connected cards' own, each as this build says it, then
// the skills a release retired (to the trash), before the baseline commit; an owner's own skill file is never created or
// deleted here.
const convergeSkills = async (run: BootRun): Promise<void> => {
    const { logger, services } = run;
    await ensureApprovalsSkill(services).catch((error: unknown) => logger.warn({ err: error }, "approvals skill not converged"));
    await reconcileSkills(run);
    await refreshCliSkills(capabilityCtx(services)).then(
        (written) => (written.length > 0 ? logger.info({ written }, "skills: connected cards' skills brought up to this version") : undefined),
        (error: unknown) => logger.warn({ err: error }, "skills: the connected cards' skills stay as they were written"),
    );
    try {
        const pass = await retireSkills(services, run.config.historyRoot);
        if (pass.trashed.length > 0 || pass.skipped.length > 0) {
            logger.info(
                { trashed: pass.trashed, kept: pass.kept, skipped: pass.skipped },
                "skills: retired daemon skills moved to the trash; skipped ones were left as they are",
            );
        }
    } catch (error) {
        logger.warn({ err: error }, "skills: the retired-skill pass could not list the loaded skills, nothing was removed");
    }
};

const reconcileSkills = async ({ logger, services }: BootRun): Promise<void> => {
    try {
        const { settings, unreadable } = await services.sandboxSettings.load();
        // Defaults standing in for an unreadable file are nobody's choice, so they switch no tool.
        if (unreadable) {
            logger.warn("settings.json could not be read by this build, so the baked-tool skills stay as they are");
            return;
        }
        await reconcileBakedSkills(services, settings.skills);
    } catch (error) {
        logger.warn({ err: error }, "skill reconcile failed");
    }
};

// A credential written into the agent-readable manifest or settings file by hand rather than through a save is moved to
// the private store before any turn can read it; best-effort.
const vaultLooseSecrets = async ({ logger, services }: BootRun): Promise<void> => {
    // Together: each sweeps a file and a vault of its own.
    const [moved, settings] = await Promise.all([
        services.vaultManifestSecrets().catch((error: unknown) => {
            logger.warn({ err: error }, "capability credentials: could not be moved out of the manifest, they stay readable to the agent");
            return [];
        }),
        // Tracked, as the manifest is, so an unswept secret would be committed, not just readable.
        services.vaultExtensionSettingSecrets().catch((error: unknown) => {
            logger.warn({ err: error }, "extension setting secrets: could not be moved out of the tracked file, they stay readable to the agent");
            return [];
        }),
    ]);
    if (moved.length > 0) {
        logger.info({ capabilities: moved }, "capability credentials moved out of the workspace manifest into the private store");
    }
    if (settings.length > 0) {
        logger.info({ extensions: settings }, "extension setting secrets moved out of the tracked settings file into the private store");
    }
    // Masking (agent-redaction.ts) has a length floor below which a stored value masks only in a secret-like context.
    const unmaskable = unmaskableSecrets(
        await services.secretRegistry().catch((error: unknown) => {
            logger.warn({ err: error }, "secrets: the stores could not be read, so every tool result is withheld until they can");
            return [];
        }),
    );
    if (unmaskable.length > 0) {
        logger.warn(
            { secrets: unmaskable },
            "these stored secrets are too short to mask everywhere: they are masked only right after a key, flag or URL that names a secret, and reach the model in full anywhere else: replace them with longer values",
        );
    }
};

// Said only when something moved: every later boot finds the marker and does nothing.
const moveDeploySecrets = async ({ config, logger, services }: BootRun): Promise<void> => {
    const outcome = await moveDesiredStateSecrets(config.workspaceRoot, config.historyRoot, services.sandboxSecrets);
    if (outcome !== undefined) {
        logger.info(outcome, "secrets: the desired-state repo's secrets were copied into the sandbox's own store; the repo is left as it was");
    }
};

// Said only when it changed something: every later boot finds the repo standing.
const ensureProjectFolderRepo = async ({ config, logger, services }: BootRun): Promise<void> => {
    const name = projectDirOf(config);
    if (name === undefined) {
        return;
    }
    const outcome = await ensureProjectRepo(services.workspace, config.historyRoot, name);
    if (outcome !== "already a repo" && outcome !== "left to relocation") {
        logger.info({ repo: name, outcome }, "project folder: its repo is in place, with its git dir on /history");
    }
};

// A project sandbox's note says which folder is the owner's. A sandbox with none drops a note an earlier release left:
// the desktop app's one sandbox per computer named its attached folders there, and their sync went with it (2026-10-21).
const noteProjectFolder = async ({ config, logger }: BootRun): Promise<void> => {
    const name = projectDirOf(config);
    if (name === undefined) {
        if (await dropProjectNote(config.workspaceRoot)) {
            logger.info({}, "project note: dropped, this sandbox's folders are no longer synced with the owner's computer");
        }
        return;
    }
    if (await convergeProjectNote(config.workspaceRoot, name)) {
        logger.info({ repo: name }, "project folder: the workspace's AGENTS.md tells agents it is the owner's");
    }
};

// Starts a repair nothing behind the gate needs once the gate opens, so its git does not compete with the steps still
// holding it. The step that arms it is over at once.
const pastTheGate = (services: Services, repair: () => Promise<void>): void => void services.boot.converged.then(repair);

// The converging work every held data route waits on, in the order the browser lists it. A request arriving mid-boot
// queues on the gate rather than reading half-built state, and the browser is told which steps are running. Steps
// overlap where `after` says so (chain/boot-order.ts), and each comment says what a step must not run before.
// `role.container` owns the shared ~/.ssh and ~/.claude; `role.roots` owns the workspace and history roots.
export const BOOT_STEPS: readonly BootChainStep[] = [
    // authorized_keys is container-local and rebuilt from /history's enrollments before sshd serves a reconnect.
    {
        key: "authorizedKeys",
        label: "Restoring desktop enrollments",
        after: [],
        when: ({ role }) => role.container,
        run: ({ services }) => restoreAuthorizedKeys(services),
        failure: "authorized_keys not restored, enrolled machines will be refused until they re-enroll",
    },
    // Before the gate: an app opened first would start on an empty folder and make a new one.
    {
        key: "appHomes",
        label: "Bringing back your apps' settings and sign-ins",
        after: [],
        when: ({ appHomes }) => appHomes !== undefined,
        run: async ({ appHomes }) => appHomes?.ready,
        failure: "app homes: not every app's settings are on the history volume, the next boot tries again",
    },
    // Before the gate: a CLI spawned mid-link would fork the session stores.
    {
        key: "claudeState",
        label: "Linking conversation state",
        after: [],
        when: ({ role }) => role.container,
        run: ({ services }) => linkClaudeState(services.workspace.root),
        failure: "claude session state not persisted, sessions will not survive a rebuild whole",
    },
    {
        key: "sshHosts",
        label: "Linking ssh hosts",
        after: [],
        when: ({ role }) => role.container,
        run: ({ config }) => linkSshHosts(config.historyRoot),
        failure: "ssh hosts dir not persisted, git access and ssh aliases will not survive a rebuild",
    },
    // After the link, which is where an older build left its keys: each goes into the key store, and its alias is
    // repointed at the public half, so no private key stays where the agent's shell reads.
    {
        key: "sshKeys",
        label: "Moving ssh keys into the key store",
        after: ["sshHosts"],
        when: ({ role }) => role.container,
        run: async ({ services, logger }) => {
            const moved = await adoptLegacySshKeys(services.sshKeys);
            if (moved.length > 0) {
                logger.info({ aliases: moved }, "ssh keys: moved into the key store; the agent signs with them through the ssh agent");
            }
        },
        failure: "ssh keys not moved into the key store, so those aliases still read their key from a file the agent can read",
    },
    // Before vaultSecrets, whose masking check then sees the values it copied.
    {
        key: "deploySecrets",
        label: "Moving deploy secrets into the sandbox's store",
        after: [],
        when: ({ role }) => role.roots,
        run: moveDeploySecrets,
        failure: "the desired-state repo's secrets were not copied into the sandbox's own store; the next boot tries again",
    },
    { key: "vaultSecrets", label: "Securing stored credentials", after: ["sshKeys", "deploySecrets"], run: vaultLooseSecrets },
    // Before any step that starts a process of its own.
    { key: "staleSessions", label: "Sweeping stale sessions", after: [], when: ({ role }) => role.container, run: sweepStaleSessions },
    // The first step that starts git and the first that can commit, so after the sweep and after the secrets are out of
    // the tracked files. A failure reads as not fresh, so the baseline commit is skipped; local roots are taken as they stand.
    {
        key: "rootRepo",
        label: "Preparing the workspace repo",
        after: ["vaultSecrets", "staleSessions"],
        when: ({ role }) => role.roots,
        run: async (boot) => {
            const { services, config, traits } = boot;
            boot.freshRoot = await (traits.relocateGitDirs
                ? ensureRootRepo(services.workspace, config.historyRoot, defaultGit, services.workspaceArrivedEmpty)
                : ensureLocalRootRepo(services.workspace, defaultGit, services.workspaceArrivedEmpty));
        },
        failure: "root workspace repo not ensured, the Changes review will degrade",
    },
    // Before every step that runs git in a repository: each of them fails on a pointer that leads nowhere, and says so
    // on every boot without mending it. After rootRepo, whose git dir it does not touch.
    {
        key: "lostGitDirs",
        label: "Checking that repositories have their git dirs",
        after: ["rootRepo"],
        when: ({ role, traits }) => role.roots && traits.relocateGitDirs,
        run: ({ services, config, logger }) => restoreLostGitDirs(services.workspace, config.historyRoot, logger),
        failure: "repositories that lost their git dir not looked for, any such folder stays unreadable to git",
    },
    // After rootRepo, whose excludes it re-syncs once the folder is a repo, so the baseline leaves the project out; before
    // repoGitDirs, which converges its git dir as it does every repo's.
    {
        key: "projectRepo",
        label: "Making your project folder a repo",
        after: ["lostGitDirs"],
        when: ({ role, traits, config }) => role.roots && traits.relocateGitDirs && projectDirOf(config) !== undefined,
        run: ensureProjectFolderRepo,
        failure: "project folder not made a repo, its files read as the workspace's own in the Changes review",
    },
    // Scanners already exclude the shelf, so its presence on disk is the whole affordance.
    {
        key: "referenceShelf",
        label: "Ensuring the reference shelf",
        after: [],
        when: ({ role, traits }) => role.roots && traits.ownsWorkspaceConfig,
        run: ({ config }) => mkdir(join(config.workspaceRoot, REFERENCE_DIR), { recursive: true }),
        failure: "reference shelf not ensured, refs/ drops have no target",
    },
    // A restart strands both: a half-written export would read as packing, an arrival's review token died with the process.
    {
        key: "staleExports",
        label: "Sweeping interrupted exports and arrivals",
        after: [],
        when: ({ role }) => role.roots,
        run: ({ config, logger }) =>
            Promise.all([
                sweepStaleExports(config.historyRoot).catch((error: unknown) =>
                    logger.warn({ err: error }, "stale exports not swept, an interrupted export may still read as packing"),
                ),
                sweepArrivals(config.historyRoot).catch((error: unknown) =>
                    logger.warn({ err: error }, "abandoned arrival spools not swept, they hold disk until the next boot"),
                ),
            ]),
    },
    // After rootRepo and before worktrees load, so a repo's git dir resolves the same inside an isolated turn.
    {
        key: "repoGitDirs",
        label: "Healing repository git dirs",
        after: ["projectRepo"],
        when: ({ role, traits }) => role.roots && traits.relocateGitDirs,
        run: ({ services, config, logger }) => ensureRepoGitDirs(services.workspace, config.historyRoot, logger),
    },
    // After every step above it: it writes settings, connections and automations through the stores they converge.
    {
        key: "definitionSeed",
        label: "Seeding the sandbox definition",
        when: ({ role, traits, config }) => role.roots && traits.ownsWorkspaceConfig && config.sandbox.definitionSeed !== "",
        run: seedDefinition,
        failure: "sandbox definition not seeded, the workspace opens as it arrived",
    },
    // Before the gate, so an /events stream opened mid-boot never sees an empty fleet.
    {
        key: "agentsRegistry",
        label: "Loading conversations",
        after: ["definitionSeed"],
        run: ({ services }) => services.agents.init(),
        failure: "agents registry not initialized, the fleet starts empty",
    },
    // Before the gate, so a land's version commit a restart cut holds its repos before any turn starts or resumes there.
    {
        key: "pendingVersions",
        label: "Committing lands a restart cut",
        after: ["agentsRegistry"],
        when: ({ role }) => role.roots,
        run: async ({ services }) => settlePendingVersions(services),
        failure: "lands a restart cut were not versioned, their paths stay uncommitted in the main tree",
    },
    // Once per repository, past the gate and under each repo's lock: a diff of the whole tree, which a big repository
    // takes seconds over.
    {
        key: "execBits",
        label: "Repairing scripts stored without their executable bit",
        after: ["pendingVersions"],
        when: ({ role, traits }) => role.roots && traits.relocateGitDirs,
        run: async ({ services, logger }) => {
            pastTheGate(services, () => repairWorkspaceExecutableBits(services, logger));
        },
    },
    // Past the gate, a branch at a time under its own locks: a card that offers to land nothing waits a moment longer.
    {
        key: "lostSubmodules",
        label: "Repairing conversations that lost a submodule with their checkout",
        after: ["pendingVersions"],
        when: ({ role, traits }) => role.roots && traits.relocateGitDirs,
        run: async ({ services, logger }) => {
            pastTheGate(services, () => restoreLostSubmodules(services, logger));
        },
    },
    // After the root repo, which converges the same links and excludes, and after the seed, whose settings name the tools.
    {
        key: "skills",
        label: "Converging agent skills",
        after: ["definitionSeed"],
        when: ({ role, traits }) => role.roots && traits.ownsWorkspaceConfig,
        run: convergeSkills,
    },
    // Before the baseline, so a fresh root's first commit already holds the note.
    {
        key: "projectNote",
        label: "Telling agents about your project folder",
        after: ["definitionSeed"],
        when: ({ role, traits }) => role.roots && traits.ownsWorkspaceConfig,
        run: noteProjectFolder,
        failure: "project note not written, agents are not told which folder is the owner's",
    },
    // After every step above it, so every daemon-owned file exists and Changes starts clean.
    {
        key: "baseline",
        label: "Taking the workspace baseline",
        when: ({ freshRoot }) => freshRoot,
        run: ({ services }) => commitRootBaseline(services.workspace),
        failure: "root baseline commit failed, the Changes review will start dirty",
    },
    // The in-container vpn and otp CLIs read it from /run to reach the daemon's routes.
    {
        key: "agentToken",
        label: "Writing the agent token",
        after: [],
        when: ({ traits }) => traits.containerCapabilities,
        run: ({ services }) => writeAgentToken(services.agentToken),
        failure: "agent token: could not write",
    },
];

// Closes the data gate. Called before the listeners come up, so no request can slip past an undeclared chain.
export const declareBootSteps = (services: Services): void => services.boot.declare(BOOT_STEPS);

export const runBootSteps = async (phase: BootPhase, runnerEnv: RunnerModeEnv | undefined): Promise<void> => {
    const boot: BootRun = { ...phase, runnerEnv, freshRoot: false };
    await runInOrder(BOOT_STEPS, async (step) => {
        // Its git, and whatever it arms, counted as `bg boot.<key>`: before the phases past the gate, nothing names it.
        const run = async (): Promise<void> => {
            if (step.when?.(boot) !== false) {
                await inBackground(`boot.${step.key}`, () => step.run(boot));
            }
        };
        // A step with a `failure` sentence is one boot goes on without: it reads failed and the sentence is logged.
        const { failure } = step;
        await (failure === undefined
            ? phase.services.boot.step(step.key, run)
            : phase.services.boot.tolerate(step.key, run, (error) => phase.logger.warn({ err: error }, failure)));
    });
};
