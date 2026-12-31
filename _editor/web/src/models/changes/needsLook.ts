import { sandboxShallowRef } from "@intentic/extension-api";
import type { BackupStatus } from "@intentic/sandbox-contract/schemas/git/backup";
import { isScratch, type GitChange, type OriginAgent, type RepoChanges } from "@intentic/sandbox-contract/schemas/git/git";
import { useNow } from "@intentic/ui/async";
import { computed, type ComputedRef, type MaybeRefOrGetter, toValue, watch } from "vue";
import { nativeSaysShell } from "../../app/environments/nativeApp";
import { useAudience } from "../../app/useAudience";
import { isShared, SHARED_SCOPE, type ViewScope } from "../../app/workspaceScope";
import { truncatedRecordable } from "../workspace/changes/scratchFolders";
import { problemRepos } from "./backup/backupWords";
import { useBackup } from "./backup/useBackup";
import type { LandingAgent } from "./landing";
import { useChanges } from "./useChanges";

// WHETHER THE CHANGES PANEL HAS ANYTHING TO ASK OF A PERSON (2026-12-24). A hands-on sandbox always shows it: committing
// is the person's. A hands-off one lands, saves and backs up by itself, so its uncommitted files are only ever on their
// way to history, and listing them for those seconds read as work to do. There the panel's tab, and the count on the
// Workspace tile, stand only for what the sandbox will not finish by itself, or has not in the time it takes.
//
// Each thing that is not done yet waits out its own patience, counted from when it began:
//   landed work        saved about 15 s after it lands, once its message is drafted; past LANDED_PATIENCE_MS it is stuck
//   anything else      no conversation landed it: written in a terminal, synced, uploaded. Said once it is certain it is
//                      not a land whose record is still being read; the sandbox saves it after a quiet minute and a half
//   a conflict, an operation left halfway, a refused press or backup: nothing the sandbox does clears these, so at once

export const LANDED_PATIENCE_MS = 120_000;
export const OUTSIDE_PATIENCE_MS = 10_000;

export interface NotDone {
    readonly key: string;
    readonly patienceMs: number;
    /** When it began, where the sandbox says so; otherwise the moment this window first saw it. */
    readonly since?: number | undefined;
}

export interface ChangesStanding {
    readonly repos: readonly RepoChanges[];
    readonly originAgents: Readonly<Record<string, OriginAgent>>;
    readonly landing: readonly LandingAgent[];
    readonly backup: BackupStatus | undefined;
    /** The scopes a press here was refused in. */
    readonly refused: Iterable<string>;
    /** Why the list itself could not be read. */
    readonly unread: string | undefined;
}

const atOnce = (key: string): NotDone => ({ key, patienceMs: 0 });

const haltedIn = (repo: RepoChanges): boolean =>
    repo.error !== undefined || repo.conflicted.length > 0 || repo.operation !== undefined || repo.mainBranch !== undefined;

// One uncommitted file: a land's, waiting on the last of its landings to be saved, or somebody's own.
const fileNotDone = (repo: RepoChanges, path: string, originAgents: ChangesStanding["originAgents"]): NotDone => {
    const key = JSON.stringify([repo.repo, path]);
    const origins = repo.origins?.[path] ?? [];
    if (origins.length === 0) {
        return { key, patienceMs: OUTSIDE_PATIENCE_MS };
    }
    const landed = origins.flatMap((id) => originAgents[id]?.landedAt ?? []);
    return { key, patienceMs: LANDED_PATIENCE_MS, since: landed.length === 0 ? undefined : Math.max(...landed) };
};

const repoNotDone = (repo: RepoChanges, originAgents: ChangesStanding["originAgents"]): readonly NotDone[] => {
    if (haltedIn(repo)) {
        return [atOnce(JSON.stringify([repo.repo]))];
    }
    const saved = (change: GitChange): boolean => !isScratch(change.path, repo.scratch ?? []);
    const files = [...repo.staged, ...repo.unstaged.filter(saved)].map((change) => fileNotDone(repo, change.path, originAgents));
    // Rows past the daemon's budget, whose origins nobody can read here: as patient as a land.
    return truncatedRecordable(repo) > 0 ? [...files, { key: JSON.stringify([repo.repo, `cut`]), patienceMs: LANDED_PATIENCE_MS }] : files;
};

/** Everything not in history, or not on its way to the remote, and how long each may take before it is a person's. */
export const notDone = ({ repos, originAgents, landing, backup, refused, unread }: ChangesStanding): readonly NotDone[] => [
    ...repos.flatMap((repo) => repoNotDone(repo, originAgents)),
    ...landing.map((agent) => ({ key: `landing ${agent.id}`, patienceMs: LANDED_PATIENCE_MS })),
    // One an agent was handed is being worked on; it is a person's again if that ends without fixing it.
    ...problemRepos(backup)
        .filter((repo) => repo.problem?.fixing === undefined)
        .map((repo) => atOnce(`backup ${repo.repo}`)),
    ...[...refused].map((scope) => atOnce(`refused ${scope}`)),
    ...(unread === undefined ? [] : [{ key: `unread`, patienceMs: LANDED_PATIENCE_MS }]),
];

/** Whether one of them has outlasted its patience by `now`; `seen` holds when this window first saw each. */
export const outlasted = (entry: NotDone, seen: ReadonlyMap<string, number>, now: number): boolean =>
    now - (entry.since ?? seen.get(entry.key) ?? now) >= entry.patienceMs;

// When this window first saw each thing not done, forgotten as it is done. Shared, so the tile and the tab agree.
const firstSeen = sandboxShallowRef<ReadonlyMap<string, number>>(() => new Map());

const follow = (entries: readonly NotDone[]): void => {
    const held = firstSeen.value;
    if (entries.length === held.size && entries.every(({ key }) => held.has(key))) {
        return;
    }
    const now = Date.now();
    firstSeen.value = new Map(entries.map(({ key }) => [key, held.get(key) ?? now]));
};

const TICK_MS = 5_000;

/**
 * Whether the Changes panel is worth showing for the copy in view. Always, hands-on, and for a conversation's own copy,
 * which nothing saves until its turn ends.
 */
export function useNeedsLook(view: MaybeRefOrGetter<ViewScope> = SHARED_SCOPE): ComputedRef<boolean> {
    const { maker } = useAudience();
    const automatic = computed(() => maker.value && isShared(toValue(view)));
    const changes = useChanges();
    const backup = useBackup(() => automatic.value);
    const entries = computed<readonly NotDone[]>(() =>
        automatic.value
            ? notDone({
                  repos: changes.repos.value,
                  originAgents: changes.originAgents.value,
                  landing: changes.arriving.value,
                  backup: backup.status.value,
                  refused: changes.failures.value.keys(),
                  unread: changes.error.value,
              })
            : [],
    );
    watch(
        entries,
        (now) => {
            if (automatic.value) {
                follow(now);
            }
        },
        { immediate: true },
    );
    // The app draws the count on its own dock with this page out of sight.
    const now = useNow(() => entries.value.length > 0, TICK_MS, { whileHidden: nativeSaysShell() });
    return computed(() => !automatic.value || entries.value.some((entry) => outlasted(entry, firstSeen.value, now.value)));
}
