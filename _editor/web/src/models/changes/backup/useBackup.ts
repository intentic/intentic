import { errorMessage } from "@intentic/base/errors";
import { sandboxRef } from "@intentic/extension-api";
import type { BackupStatus } from "@intentic/sandbox-contract/schemas/git/backup";
import { computed } from "vue";
import { floorUnlessPushed } from "../../../client/sandbox/daemon/runtimePushes";
import { rpcQuery } from "../../../client/sandbox/rpcQuery";
import { sandboxRpc } from "../../../client/sandbox/sandboxRpc";
import { supportsRoute } from "../../../client/sandbox/useDaemonRoutes";
import { useSandboxQuery } from "../../../client/sandbox/useSandboxQuery";
import { rpcPrefix } from "../../../lib/queryKeys";
import { queryClient } from "../../../lib/queryPersistence";
import { useSandboxSettings } from "../../sandbox/useSandboxSettings";

// WHETHER THE WORK IS BACKED UP (`git.backup`, schemas/git/backup.ts), and the three presses a problem can ask of a
// person: back up now, let what the secret check held go, and send as a pull request instead. Read again on the
// daemon's `backup` push (runtime-state.ts; queryKeys.ts files it under `git-backup`), and on a slow timer only for a
// daemon that does not push it.
//
// A daemon from before the route has no answer, which reads as unknown (`status` undefined): never as a problem.

const FLOOR_MS = 15_000;

// The presses under way, by repository (`*` for every repository), so each press keeps its spinner from click to answer.
const pressing = sandboxRef<ReadonlySet<string>>(() => new Set());
// The last refusal of a press, by repository, in the daemon's words: the press that met it shows it.
const refusals = sandboxRef<ReadonlyMap<string, string>>(() => new Map());

const EVERY = `*`;

const pressed = async (repo: string | undefined, run: () => Promise<void>): Promise<boolean> => {
    const key = repo ?? EVERY;
    pressing.value = new Set([...pressing.value, key]);
    const refused = new Map(refusals.value);
    refused.delete(key);
    refusals.value = refused;
    try {
        await run();
        return true;
    } catch (error) {
        refusals.value = new Map([...refusals.value, [key, errorMessage(error)]]);
        return false;
    } finally {
        const still = new Set(pressing.value);
        still.delete(key);
        pressing.value = still;
        await queryClient.invalidateQueries({ queryKey: rpcPrefix(`git.backup`) });
    }
};

export function useBackup() {
    const served = computed(() => supportsRoute(`git.backup`));
    const { query } = useSandboxQuery({
        ...rpcQuery(`git.backup`),
        enabled: served,
        retry: false,
        refetchInterval: () => floorUnlessPushed(`backup`, FLOOR_MS),
    });
    const { settings, save } = useSandboxSettings();

    // Undefined while unread, on a failed read and on a daemon without the route: unknown, which no surface reads as a problem.
    const status = computed<BackupStatus | undefined>(() => (served.value && query.isError.value === false ? query.data.value : undefined));

    /** Back up every repository, or the one named, without waiting for the quiet moment. */
    const backupNow = (repo?: string): Promise<boolean> => pressed(repo, async () => {
        await sandboxRpc.git.backupNow(repo === undefined ? {} : { repo });
    });

    /** "It is not a secret": let what the check held go, up to the commit it was shown on. */
    const allow = (repo: string, through: string): Promise<boolean> => pressed(repo, async () => {
        await sandboxRpc.git.backupAllow({ repo, through });
    });

    /** Back up as a review branch and a pull request from now on, then send. */
    const sendAsPullRequest = (repo: string): Promise<boolean> =>
        pressed(repo, async () => {
            const current = settings.value;
            if (current === undefined) {
                throw new Error(`The sandbox's settings are not read yet.`);
            }
            if (current.backupDestination !== `pull-request`) {
                await save.mutateAsync({ backupDestination: `pull-request` });
            }
            await sandboxRpc.git.backupNow({ repo });
        });

    return {
        status,
        backupNow,
        allow,
        sendAsPullRequest,
        busy: (repo?: string): boolean => pressing.value.has(repo ?? EVERY) || pressing.value.has(EVERY),
        refusal: (repo?: string): string | undefined => refusals.value.get(repo ?? EVERY),
    };
}
