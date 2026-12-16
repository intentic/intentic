import type { CheckoutPress, CheckoutPressResult, CheckoutUsage, StorageCategoryId, StorageReport } from "@intentic/sandbox-contract/schemas/metrics";
import { t } from "@intentic/ui/i18n";
import { computed, watch } from "vue";
import { queryClient } from "../../../../lib/queryPersistence";
import { rpcQuery } from "../../../../client/sandbox/rpcQuery";
import { sandboxRpc } from "../../../../client/sandbox/sandboxRpc";
import { useSandboxQuery } from "../../../../client/sandbox/useSandboxQuery";
import { useTier } from "../../../../client/sandbox/useTier";
import { supportsRoute } from "../../../../client/sandbox/useDaemonRoutes";
import { useOperation } from "../../../../workbench/operations/operations";
import { afterPress } from "./checkoutsView";
import { PRESSING_MANY, useStorageClean } from "./storageClean";
import { cleanedNotice } from "./storageView";

// The Disk card's data: the daemon's last measurement, a scan that leaves it on screen until the new one lands, and a
// clean (of one category from its page, or of several ticked in the card's clean-up list) that measures again once it
// is done. The daemon holds the one scan, so a second window joins it. Both runs
// are the sandbox's, kept in the operations ledger: a clean takes as long as the folder is big, and the card opened
// again meanwhile holds its buttons and then says what it freed.

// What the operations ledger says while a checkout press runs, and on its receipt.
const pressingWhat = (press: CheckoutPress, name: string): string => {
    switch (press) {
        case `cleanBuildOutput`:
            return t(`sandbox.useSandboxStorage.cleaningBuildOutput`, { name });
        case `release`:
            return t(`sandbox.useSandboxStorage.freeingCheckout`, { name });
        case `trash`:
            return t(`sandbox.useSandboxStorage.trashingCheckout`, { name });
    }
};

export function useSandboxStorage() {
    const { canShip } = useTier();
    // compat(daemon<1.309.0): the system.storage route is absent from older daemons; maintainer-floored at the daemon too.
    const available = computed(() => canShip.value && supportsRoute(`system.storage`));
    const read = rpcQuery(`system.storage`, undefined, { unpersisted: true });
    const { query, error, loaded } = useSandboxQuery({ ...read, enabled: available, staleTime: 0 });
    const scanning = useOperation(`sandbox/storage/scan`);
    // The one clean run, the disk-pressure surfaces' too (storageClean.ts).
    const { cleaning, clean: cleanCategories } = useStorageClean();
    // Which category is being cleaned, by the run's own tag; PRESSING_MANY while a ticked list goes one after another.
    const cleaningCategory = computed(() => (cleaning.busy.value ? cleaning.operation.value?.tag : undefined));

    // A scan answers when it ends, however long that takes; the daemon's own time limit bounds it, not the tab's.
    // Quiet: its end is the card's own figures changing.
    const scan = async (): Promise<void> => {
        await scanning.run({
            what: t(`sandbox.sandboxStorageCard.measuring`),
            failed: t(`sandbox.useSandboxStorage.couldntMeasure`),
            quiet: true,
            task: async () => {
                const report = await sandboxRpc.system.scanStorage(undefined, { context: { deadline: false } });
                queryClient.setQueryData<StorageReport>(read.queryKey.value, report);
            },
        });
    };

    // A failed cancel leaves the scan to run out on its own, which answers the waiting press anyway.
    const cancel = (): void => {
        void sandboxRpc.system.cancelStorageScan().catch(() => undefined);
    };

    // One after another in one run, each the daemon's own clean, then one measurement for all of them.
    const clean = async (categories: readonly StorageCategoryId[]): Promise<void> => {
        if (!(await cleanCategories(categories))) {
            return;
        }
        // What the clean freed is only true of the disk once measured again.
        await scan();
    };

    // Conversations' checkouts one at a time (the daemon's pressCheckout), several in one run for the card's "free every
    // landed one". Each row's new standing is written into the report as it goes rather than measured again: a scan
    // reads every file, and only these rows moved. The first refusal ends the run, and says why.
    const pressing = useOperation<CheckoutPressResult[]>(`sandbox/storage/checkout`);
    const pressingCheckout = computed(() => (pressing.busy.value ? pressing.operation.value?.tag : undefined));
    const pressCheckouts = async (rows: readonly CheckoutUsage[], press: CheckoutPress, name: string): Promise<void> => {
        if (pressing.busy.value || rows.length === 0) {
            return;
        }
        await pressing.run({
            what: pressingWhat(press, name),
            tag: rows.length === 1 ? rows[0]?.id : PRESSING_MANY,
            failed: t(`sandbox.useSandboxStorage.couldntPress`, { name }),
            task: async () => {
                const results: CheckoutPressResult[] = [];
                for (const row of rows) {
                    results.push(await sandboxRpc.system.pressCheckout({ id: row.id, press }, { context: { deadline: false } }));
                    queryClient.setQueryData<StorageReport | undefined>(read.queryKey.value, (report) => afterPress(report, row.id, press));
                }
                return results;
            },
        });
    };

    // Another window's scan is this one's too: joining it is how this card learns when it ends.
    watch(
        () => query.data.value?.scanning === true,
        (elsewhere) => {
            if (elsewhere && !scanning.busy.value) {
                void scan();
            }
        },
    );

    return {
        available,
        report: computed(() => query.data.value),
        loaded,
        readError: error,
        scanning: computed(() => scanning.busy.value || query.data.value?.scanning === true),
        scanNotice: scanning.failure,
        cleanNotice: cleaning.failure,
        cleaned: cleaning.value,
        cleanedNotice: computed(() => cleanedNotice(cleaning.value.value ?? [])),
        cleaningCategory,
        pressNotice: pressing.failure,
        pressingCheckout,
        scan,
        cancel,
        clean,
        pressCheckouts,
    };
}
