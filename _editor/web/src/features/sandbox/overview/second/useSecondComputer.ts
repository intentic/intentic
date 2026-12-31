import { type NamedSecondHost } from "@intentic/sandbox-contract/schemas/second-host";
import { SandboxHttpError } from "../../../../client/sandbox/sandboxHttpError";
import { sandboxRpc } from "../../../../client/sandbox/sandboxRpc";
import { supportsRoute } from "../../../../client/sandbox/useDaemonRoutes";
import { useSandbox } from "../../../../client/sandbox/useSandbox";
import { apiClient } from "../../../../lib/useApi";
import { useOperation } from "../../../../workbench/operations/operations";
import { t } from "@intentic/ui/i18n";
import { computed } from "vue";

type Named = Extract<NamedSecondHost, { ok: true }>;

/* NAMING THE COMPUTER THAT WOULD TAKE THE OPEN SANDBOX OVER, and taking that back. The sandbox's daemon carries the naming
 * between the two computers (contract second-host.ts); the platform learns of it from the named one's own asks, so the
 * list is read again after either. */
export function useSecondComputer() {
    const { active, refresh } = useSandbox();
    // Undefined on a platform from before, and for a reader whose sandbox it is not.
    const second = computed(() => active.value?.secondHost);
    const offered = computed(
        () => active.value?.tier === `owner` && active.value.hosted === null && second.value !== undefined && supportsRoute(`secondHost.name`),
    );
    const takenOver = computed(() => active.value?.takenOver ?? undefined);

    const naming = useOperation<Named>(`overview/second/name`);
    const dropping = useOperation(`overview/second/drop`);

    const name = async (to: string, label: string, place?: string): Promise<void> => {
        dropping.dismiss();
        await naming.run({
            what: t(`sandbox.second.naming`, { host: label }),
            failed: t(`sandbox.second.nameFailed`, { host: label }),
            quiet: true,
            task: async () => {
                const answer = await sandboxRpc.secondHost.name({ to, ...(place === undefined ? {} : { place }) });
                if (!answer.ok) {
                    throw new SandboxHttpError(409, answer.message);
                }
                await refresh();
                return answer;
            },
        });
    };
    const drop = async (): Promise<void> => {
        const sandboxId = active.value?.id;
        if (sandboxId === undefined) {
            return;
        }
        naming.dismiss();
        await dropping.run({
            what: t(`sandbox.second.dropping`),
            failed: t(`sandbox.second.dropFailed`),
            quiet: true,
            task: async () => {
                await apiClient.sandbox.dropSecond({ sandboxId });
                await refresh();
            },
        });
    };
    return { second, offered, takenOver, naming, dropping, name, drop };
}
