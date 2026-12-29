import type { DownloadedFile } from "@intentic/sandbox-contract/schemas/sends";
import { formatBytes, timeAgo } from "@intentic/ui/format";
import { t } from "@intentic/ui/i18n";
import { computed, type MaybeRefOrGetter, toValue } from "vue";
import { sandboxRpc } from "../../client/sandbox/sandboxRpc";
import { floorUnlessPushed } from "../../client/sandbox/daemon/runtimePushes";
import { supportsRoute } from "../../client/sandbox/useDaemonRoutes";
import { useSandboxQuery } from "../../client/sandbox/useSandboxQuery";
import { rpcKey } from "../../lib/queryKeys";
import { ringPercent } from "./arriving";

// THIS SANDBOX'S DOWNLOADS (2026-12-28): everything that arrived in it, whoever it came from, as the daemon lists it:
// what its browser fetched, what was sent here from a computer or another sandbox, and the files of contacts' messages.

/** Whether this sandbox lists what arrived; one from before does not, and then nothing offers the list. */
export const hasDownloads = computed(() => supportsRoute(`downloads.list`));

export const useDownloads = (enabled: MaybeRefOrGetter<boolean> = true) => {
    const { query, loaded } = useSandboxQuery({
        queryKey: rpcKey(`downloads.list`),
        queryFn: async () => (await sandboxRpc.downloads.list()).files,
        enabled: computed(() => toValue(enabled) && hasDownloads.value),
        // allow(product-polling): only for a daemon that does not push `downloads` (floorUnlessPushed); none otherwise
        refetchInterval: computed(() => floorUnlessPushed(`downloads`, 30_000)),
    });
    const files = computed(() => query.data.value ?? []);
    const arriving = computed(() => files.value.filter(({ state }) => state === `arriving`));
    return {
        loaded,
        files,
        arriving,
        /** How far everything arriving has got; undefined while nothing is. */
        ring: computed(() =>
            ringPercent(arriving.value.map(({ received = 0, size }) => ({ state: `progress`, receivedBytes: received, totalBytes: size }))),
        ),
    };
};

const originOf = ({ from }: DownloadedFile): string | undefined => (from?.kind === `web` ? from.host : from?.name);

/** The line under a file's name: how far it has got, why it failed, or its size, when it came and from where. Beside a folder it is in or could go to, the size gives way. */
export const downloadLine = (file: DownloadedFile, now = Date.now()): string => {
    const from = originOf(file);
    const facts = (...said: (string | undefined)[]): string => said.filter((fact) => fact !== undefined && fact !== ``).join(` · `);
    switch (file.state) {
        case `arriving`: {
            const received = formatBytes(file.received ?? 0);
            return facts(
                file.size === undefined
                    ? t(`browsers.tools.receivedSoFar`, { received })
                    : t(`browsers.tools.receivedOf`, { received, total: formatBytes(file.size) }),
                from,
            );
        }
        case `failed`:
            return facts(t(`browsers.tools.failed`), file.error ?? from);
        default:
            return facts(
                file.onPc === true ? t(`downloads.filing.onPc`) : undefined,
                file.size === undefined || file.onPc === true || file.folder !== undefined || file.suggested !== undefined ? undefined : formatBytes(file.size),
                timeAgo(file.at, { now }),
                from,
            );
    }
};
