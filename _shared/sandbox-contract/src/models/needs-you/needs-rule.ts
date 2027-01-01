import type { RunnableProviders } from "../../contracts/providers.contract.js";
import { backupTroubleOwed } from "../../schemas/backup-trouble.js";
import type { Device, SyncStatus } from "../../schemas/devices.js";
import { hostRunningSandbox } from "../../schemas/devices.js";
import type { Environment } from "../../schemas/environment.js";
import { type BackupStatus, notOnGit } from "../../schemas/git/backup.js";
import type { GitChanges } from "../../schemas/git/git.js";
import type { GitLog, GitRemoteRepos } from "../../schemas/git/git-history.js";
import { DEVICE_FEATURE_LIVE_APPLY, deviceSupports, type HostSummary } from "../../schemas/hosts.js";
import type { AccessRequests } from "../../schemas/members.js";
import type { DiskPressure } from "../../schemas/metrics.js";
import type { NeedsYouRow } from "../../schemas/needs-you.js";
import type { S2sThreadsList } from "../../schemas/s2s-views.js";
import type { ServedSettings } from "../../schemas/settings.js";
import type { Info } from "../../schemas/system.js";
import { STARTER_REPO } from "../../state/starter.js";
import { makes } from "../endpoints/model-kinds.js";
import { buildUnderWay, type HostedBuildPhase, hostedBuildPhase, type HostedBuildSeen } from "./hosted-build-phase.js";
import { holdsWork, onlyStarter, starterStateOf, type StarterState } from "./made-work.js";
import { environmentWaiting, type OneSwap, oneSwapOf, updateStaged } from "./one-swap.js";

/* WHICH ROWS "NEEDS YOU" HAS (schemas/needs-you.ts), worked out in one place. `readNeedsYou` asks the sandbox's own reads
   for what the rules stand on and `needsYouOf` judges them. The daemon answers GET /system/needs-you with both, over its
   own procedures; the editor runs the same two over an older daemon's routes, which has no such answer to give
   (features/sandbox/overview/needsYouRead.ts). */

/** What the rules stand on. A fact that could not be read is absent, and says nothing either way. */
export interface NeedsYouFacts {
    readonly now: number;
    // Whether the reader runs this sandbox: extensions and contacts are a maintainer's to answer.
    readonly maintains: boolean;
    // intentic runs the machine, rather than a computer of the owner's.
    readonly hosted: boolean;
    readonly providers?: RunnableProviders | undefined;
    readonly disk?: DiskPressure | undefined;
    readonly settings?: Pick<ServedSettings, "gpu"> | undefined;
    readonly hosts?: readonly HostSummary[] | undefined;
    readonly backup?: Pick<BackupStatus, "repos"> | undefined;
    readonly environment?: Environment | undefined;
    // On a hosted sandbox, the platform's build of the environment, and the recipe its machine last started on.
    readonly build?: HostedBuildStanding | undefined;
    // The computer running this sandbox can put an environment into it without a restart.
    readonly appliesLive?: boolean | undefined;
    readonly movedExtension?: string | undefined;
    readonly extensions?: ExtensionsPending | undefined;
    readonly sync?: SyncStatus | undefined;
    readonly remotes?: GitRemoteRepos | undefined;
    // The names at the top of the workspace, and where a starter site among them stands, read only with no remote.
    readonly names?: readonly string[] | undefined;
    readonly starter?: StarterState | undefined;
    readonly info?: Info | undefined;
    readonly access?: AccessRequests | undefined;
    readonly threads?: S2sThreadsList | undefined;
}

// What the extensions list says of those waiting for an approval of their powers.
interface ExtensionsPending {
    readonly pending: readonly unknown[];
}

export interface HostedBuildStanding {
    readonly build: HostedBuildSeen | null;
    readonly applied: string | null;
}

/** Whether a reading warrants telling the owner: under 10% free. Between 10% and 15% the daemon is already making room by
 *  itself, which is nothing to ask of anyone. */
export const diskPressing = (pressure: DiskPressure | undefined): pressure is DiskPressure =>
    pressure !== undefined && (pressure.level === "low" || pressure.level === "critical");

// Whether anything can run a turn: a connected account or subscription, an installed ACP agent, or a model endpoint that
// writes text (weights installed only to take decisions answer nobody).
const canRunTurn = (providers: RunnableProviders): boolean =>
    providers.native.length > 0 || providers.agents.length > 0 || providers.endpoints.some((endpoint) => makes(endpoint, "text"));

type Rule = (facts: NeedsYouFacts) => NeedsYouRow[];

const backupRows = (status: NeedsYouFacts["backup"]): NeedsYouRow[] =>
    (status?.repos ?? []).filter((repo) => repo.state === "problem" && repo.problem !== undefined).map((repo) => ({ kind: "backup", owed: true, repo }));

// What is wrong with the backups a computer keeps of this sandbox. A copy outside it is offered only for what git does not
// have, judged as git stands now rather than when the computer was last asked, and not where no repository has a remote
// at all: `noRemote` says that, or there is nothing to keep yet.
const hostBackupRows = (host: HostSummary, { backup, remotes }: Pick<NeedsYouFacts, "backup" | "remotes">): NeedsYouRow[] => {
    const trouble = host.backups;
    if (trouble === undefined) {
        return [];
    }
    const row: NeedsYouRow = { kind: "hostBackup", owed: backupTroubleOwed(trouble), device: host.id, trouble };
    if (trouble.kind !== "outsideNone" || backup === undefined) {
        return [row];
    }
    const missing = notOnGit(backup);
    return missing.length === 0 || remotes?.repos.length === 0 ? [] : [{ ...row, notOnGit: missing }];
};

// The owner's computers that need them: gone for a day, then hosting CI on a disk nothing keeps, then the backups one of
// them keeps of this sandbox.
const computerRows: Rule = (facts) => {
    const { hosts } = facts;
    const away = (hosts ?? []).flatMap((host): NeedsYouRow[] => (host.away === undefined ? [] : [{ kind: "away", owed: true, device: host.id, ...host.away }]));
    const disks = (hosts ?? []).flatMap((host): NeedsYouRow[] =>
        host.ciDisk === undefined ? [] : [{ kind: "ciDisk", owed: true, device: host.id, trouble: host.ciDisk }],
    );
    return [...away, ...disks, ...(hosts ?? []).flatMap((host) => hostBackupRows(host, facts))];
};

const buildPhaseOf = (build: HostedBuildStanding | undefined, hash: string, now: number): HostedBuildPhase =>
    hostedBuildPhase(build?.build ?? undefined, build?.applied ?? undefined, hash, now);

// Whether one swap brings the approved environment and the release on offer both (one-swap.ts).
const together = ({ environment, info, hosted, build, now }: NeedsYouFacts): OneSwap => {
    const waiting = environmentWaiting(environment);
    return oneSwapOf({ environment, info, hosted, buildFailed: waiting !== undefined && buildPhaseOf(build, waiting.hash, now).kind === "failed" });
};

// The change the owner approved and that is not in yet. "Rebuild needed" over a build already under way asked an hour of
// its reader for something they had already done, or that nobody needed to do, so a build, a rebuild handed to the computer
// and a live apply all read as building, owed by nobody. Where the change can go into the running sandbox the step is an
// apply, unless one was refused or a rebuild is already asked for. Where a newer release waits too, the step is the update
// that brings both: one row, owed as the environment is, and not while the release is still being downloaded.
const environmentRows: Rule = (facts) => {
    const { environment, build, appliesLive, info, now } = facts;
    const waiting = environmentWaiting(environment);
    const proposal = environment?.proposal;
    const proposed: NeedsYouRow[] = proposal !== undefined && proposal.hash !== environment?.custom?.hash ? [{ kind: "proposal", owed: true }] : [];
    const wait = environment?.rebuildWhenIdle;
    if (waiting === undefined) {
        return proposed;
    }
    if (wait?.phase === "rebuilding" || buildUnderWay(buildPhaseOf(build, waiting.hash, now))) {
        return [{ kind: "building", owed: false }, ...proposed];
    }
    if (together(facts) !== undefined) {
        const staged = updateStaged(info);
        return [{ kind: "update", owed: staged || info?.preparing === undefined, staged, environment: true }, ...proposed];
    }
    const live = environment?.liveApply?.eligible === true && appliesLive === true && wait === undefined;
    return [{ kind: live ? "apply" : "rebuild", owed: true }, ...proposed];
};

const syncStopped = (sync: SyncStatus | undefined): string[] => (sync?.machines ?? []).filter((report) => !report.agent.running).map((report) => report.hostname);

// ONLY the ports another paired sandbox took, and deliberately not every port that missed localhost: a foreign program
// holding the number, or somebody telling this device to leave it alone, is a machine working correctly.
const portsTaken = (sync: SyncStatus | undefined): number =>
    new Set((sync?.machines ?? []).flatMap((report) => report.ports.filter((port) => port.state === "held-by-sandbox").map((port) => port.port))).size;

const counted = (kind: "extensions" | "ports" | "access" | "unread" | "contacts", count: number, owed = true): NeedsYouRow[] => (count > 0 ? [{ kind, owed, count }] : []);
const when = (condition: boolean | undefined, row: NeedsYouRow): NeedsYouRow[] => (condition === true ? [row] : []);

// A full disk fails every turn's writes, the land's rebase included; a GPU hang can freeze the owner's computer.
const diskRows: Rule = ({ disk }) => (diskPressing(disk) ? [{ kind: "disk", owed: true, pressure: disk }] : []);
const gpuRows: Rule = ({ settings }) => when(settings?.gpu.pausedFor !== undefined, { kind: "gpu", owed: true });

const accountRows: Rule = ({ providers }) => when(providers !== undefined && !canRunTurn(providers), { kind: "noAccount", owed: true });

const extensionRows: Rule = ({ maintains, movedExtension, extensions }) =>
    maintains
        ? [...(movedExtension === undefined ? [] : [{ kind: "movedExtension", owed: true, reason: movedExtension } as const]), ...counted("extensions", extensions?.pending.length ?? 0)]
        : [];

// It fails silently: the card still reads "Enabled" while edits simply stop syncing.
const syncRows: Rule = ({ sync }) => {
    const devices = syncStopped(sync);
    return when(devices.length > 0, { kind: "sync", owed: true, devices });
};

// Work that exists in one place only: nothing is broken, but each is a debt that bites exactly once and takes everything
// with it. The copy comes before the remote: turning sync on is a toggle, connecting a repository is a decision. What is
// on git whole is in two places already.
const onlyCopyRows: Rule = ({ hosted, sync, backup, remotes, names, starter }) => [
    ...when(hosted && sync?.available === true && sync.syncing === false && !(backup !== undefined && notOnGit(backup).length === 0), { kind: "noCopy", owed: true }),
    ...when(remotes?.repos.length === 0 && holdsWork(names, starter ?? "unread"), { kind: "noRemote", owed: true }),
];

// Not beside the row that brings it with the environment, which says it already.
const updateRows: Rule = (facts) =>
    when(facts.info?.updateAvailable === true && together(facts) === undefined, { kind: "update", owed: false, staged: updateStaged(facts.info) });

// What other people wait on: access asked for, messages unread, sandboxes asking to be a contact.
const peopleRows: Rule = ({ maintains, access, threads }) => [
    ...counted("access", access?.requests.length ?? 0),
    ...counted("unread", (threads?.threads ?? []).filter((thread) => thread.unread > 0).length),
    ...counted("contacts", maintains ? (threads?.requests ?? 0) : 0),
];

// Worst first: the head is what a badge is about.
const RULES: readonly Rule[] = [
    diskRows,
    gpuRows,
    computerRows,
    ({ backup }) => backupRows(backup),
    accountRows,
    environmentRows,
    extensionRows,
    syncRows,
    onlyCopyRows,
    ({ sync }) => counted("ports", portsTaken(sync), false),
    updateRows,
    peopleRows,
];

/** The rows, worst first. Pure. */
export const needsYouOf = (facts: NeedsYouFacts): NeedsYouRow[] => RULES.flatMap((rule) => rule(facts));

/** The reads `readNeedsYou` asks: the contract's own procedures, called in process by the daemon and over HTTP by the editor. */
export interface NeedsYouClient {
    readonly providers: { readonly list: () => Promise<RunnableProviders> };
    readonly environment: { readonly view: () => Promise<Environment> };
    readonly settings: { readonly get: () => Promise<ServedSettings> };
    readonly peers: { readonly hosts: () => Promise<{ readonly hosts: readonly HostSummary[] }> };
    readonly desktopSync: { readonly status: () => Promise<SyncStatus> };
    readonly extensions: { readonly list: () => Promise<ExtensionsPending> };
    readonly members: { readonly requests: () => Promise<AccessRequests> };
    readonly messages: { readonly threads: () => Promise<S2sThreadsList> };
    readonly system: {
        readonly diskPressure: () => Promise<DiskPressure>;
        readonly info: () => Promise<Info>;
        readonly devices: (input: { readonly held: "true" }) => Promise<{ readonly devices: readonly Device[] }>;
    };
    readonly git: {
        readonly backup: () => Promise<Pick<BackupStatus, "repos">>;
        readonly remoteRepos: () => Promise<GitRemoteRepos>;
        readonly log: (input: { readonly repo: string; readonly limit: number }) => Promise<GitLog>;
        readonly changes: () => Promise<GitChanges>;
    };
}

export interface NeedsYouSource {
    readonly client: NeedsYouClient;
    readonly maintains: boolean;
    readonly hosted: boolean;
    // This sandbox's name on the computer that runs it, where one does; its environment names the container.
    readonly slug: (environment: Environment | undefined) => string | undefined;
    // What each side reads its own way: the platform's build of a hosted sandbox, the top of the workspace, and the
    // Extension tile's offer of an extension that moved.
    readonly hostedBuild: () => Promise<HostedBuildStanding>;
    readonly topLevel: () => Promise<readonly string[]>;
    readonly movedExtension: () => Promise<string | undefined>;
    // Hears each read that failed, a refusal of the reader's tier among them; the list goes on without what it would say.
    readonly failed?: (error: unknown) => void;
}

/** Reads what the rules stand on, at once, and judges it. What decides nothing here is not asked: the platform's build and
 *  the computer's features only over a waiting environment, the workspace only with no remote, the starter's history only
 *  while it is all there is. */
export const readNeedsYou = async (source: NeedsYouSource): Promise<NeedsYouRow[]> => {
    const { client, maintains, hosted } = source;
    const read = async <T>(ask: () => Promise<T>): Promise<T | undefined> => {
        try {
            return await ask();
        } catch (error) {
            source.failed?.(error);
            return undefined;
        }
    };
    const environment = read(() => client.environment.view());
    const standing = async (): Promise<Pick<NeedsYouFacts, "build" | "appliesLive">> => {
        const view = await environment;
        if (environmentWaiting(view) === undefined) {
            return {};
        }
        const [build, devices] = await Promise.all([
            hosted ? read(source.hostedBuild) : undefined,
            view?.liveApply?.eligible === true ? read(() => client.system.devices({ held: "true" })) : undefined,
        ]);
        const host = hostRunningSandbox(devices?.devices ?? [], source.slug(view));
        const facts = host === undefined ? undefined : devices?.devices.find((device) => device.hostId === host)?.facts;
        return { build, appliesLive: deviceSupports(facts, DEVICE_FEATURE_LIVE_APPLY) };
    };
    const kept = async (): Promise<Pick<NeedsYouFacts, "remotes" | "names" | "starter">> => {
        const remotes = await read(() => client.git.remoteRepos());
        if (remotes?.repos.length !== 0) {
            return { remotes };
        }
        const names = await read(source.topLevel);
        if (!onlyStarter(names)) {
            return { remotes, names };
        }
        const changes = await read(() => client.git.changes());
        // Its history is not asked of a site git cannot read, as the changes already say: until 1.468.0 a cloud machine lost
        // the starter's git dir, and every reading of this list ended in the same refused request.
        const unreadable = changes?.repos.some((repo) => repo.repo === STARTER_REPO && repo.error !== undefined) === true;
        const log = unreadable ? undefined : await read(() => client.git.log({ repo: STARTER_REPO, limit: 1 }));
        return { remotes, names, starter: starterStateOf({ ...(log === undefined ? {} : { data: log }), failed: log === undefined }, changes) };
    };
    const [providers, disk, settings, hosts, backup, view, built, movedExtension, extensions, sync, work, info, access, threads] = await Promise.all([
        read(() => client.providers.list()),
        maintains ? read(() => client.system.diskPressure()) : undefined,
        read(() => client.settings.get()),
        read(() => client.peers.hosts()),
        read(() => client.git.backup()),
        environment,
        standing(),
        maintains ? read(source.movedExtension) : undefined,
        maintains ? read(() => client.extensions.list()) : undefined,
        read(() => client.desktopSync.status()),
        kept(),
        read(() => client.system.info()),
        maintains ? read(() => client.members.requests()) : undefined,
        read(() => client.messages.threads()),
    ]);
    return needsYouOf({
        now: Date.now(),
        maintains,
        hosted,
        providers,
        disk,
        settings,
        hosts: hosts?.hosts,
        backup,
        environment: view,
        ...built,
        movedExtension,
        extensions,
        sync,
        ...work,
        info,
        access,
        threads,
    });
};
