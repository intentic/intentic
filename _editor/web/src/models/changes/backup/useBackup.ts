import type { BackupStatus } from "@intentic/sandbox-contract/schemas/git/backup";
import { t } from "@intentic/ui/i18n";
import { computed } from "vue";
import { useAudience } from "../../../app/useAudience";
import { floorUnlessPushed } from "../../../client/sandbox/daemon/runtimePushes";
import { rpcQuery } from "../../../client/sandbox/rpcQuery";
import { sandboxRpc } from "../../../client/sandbox/sandboxRpc";
import { supportsRoute } from "../../../client/sandbox/useDaemonRoutes";
import { useSandboxQuery } from "../../../client/sandbox/useSandboxQuery";
import { rpcPrefix } from "../../../lib/queryKeys";
import { queryClient } from "../../../lib/queryPersistence";
import { operationKey, useOperation } from "../../../workbench/operations/operations";
import { useSandboxSettings } from "../../sandbox/useSandboxSettings";

// WHETHER THE WORK IS BACKED UP (`git.backup`, schemas/git/backup.ts), and the three presses a problem can ask of a
// person: back up now, let what the secret check held go, and send as a pull request instead. Read again on the
// daemon's `backup` push (runtime-state.ts; queryKeys.ts files it under `git-backup`), and on a slow timer only for a
// daemon that does not push it.
//
// A daemon from before the route has no answer, which reads as unknown (`status` undefined): never as a problem.

const FLOOR_MS = 15_000;

export function useBackup(wanted: () => boolean = () => true) {
    const served = computed(() => supportsRoute(`git.backup`) && wanted());
    const { query } = useSandboxQuery({
        ...rpcQuery(`git.backup`),
        enabled: served,
        retry: false,
        refetchInterval: () => floorUnlessPushed(`backup`, FLOOR_MS),
    });

    // Undefined while unread, on a failed read and on a daemon without the route: unknown, which no surface reads as a problem.
    const status = computed<BackupStatus | undefined>(() => (served.value && query.isError.value === false ? query.data.value : undefined));

    return { status };
}

// A PRESS ON ONE REPOSITORY'S BACKUP IS A RUN OF THE LEDGER, by repository, so it is busy wherever that repository's
// presses are drawn, in this window or another, a second one meanwhile sends nothing, and a refusal stays beside the press
// until it has been read there, or is a receipt when no surface with the press is open.
const BACKUP_PRESS = operationKey<void>()((repo: string) => `backup/${repo}`);

/** The presses one repository's problem can ask for, and how the last of them went. Call it where a view sets up. */
export function useBackupPress(repo: () => string) {
    const { settings, save } = useSandboxSettings();
    const { maker } = useAudience();
    const { busy, failure, start } = useOperation(() => BACKUP_PRESS(repo()));

    const press = async (task: (repo: string) => Promise<unknown>): Promise<void> => {
        const pressed = repo();
        await start({
            what: maker.value ? t(`workspace.backup.maker.sending`) : t(`workspace.usePushRun.pushing`, { repo: pressed }),
            failed: t(`workspace.backup.fixTitle`, { repo: pressed }),
            // Asked for is not backed up: the daemon answers at once, and the repository's status says how the sending goes.
            quietWhen: () => true,
            task: async () => {
                try {
                    await task(pressed);
                } finally {
                    void queryClient.invalidateQueries({ queryKey: rpcPrefix(`git.backup`) });
                }
            },
        });
    };

    return {
        busy,
        /** The last press's refusal, in the daemon's words, until another press or the reader leaves it. */
        refusal: computed(() => failure.value?.detail ?? failure.value?.title),
        /** Back it up without waiting for the quiet moment. */
        backupNow: (): Promise<void> => press((pressed) => sandboxRpc.git.backupNow({ repo: pressed })),
        /** "It is not a secret": let what the check held go, up to the commit it was shown on. */
        allow: (through: string): Promise<void> => press((pressed) => sandboxRpc.git.backupAllow({ repo: pressed, through })),
        /** Back up as a review branch and a pull request from now on, then send. */
        sendAsPullRequest: (): Promise<void> =>
            press(async (pressed) => {
                const current = settings.value;
                if (current === undefined) {
                    throw new Error(`The sandbox's settings are not read yet.`);
                }
                if (current.backupDestination !== `pull-request`) {
                    await save.mutateAsync({ backupDestination: `pull-request` });
                }
                await sandboxRpc.git.backupNow({ repo: pressed });
            }),
    };
}
