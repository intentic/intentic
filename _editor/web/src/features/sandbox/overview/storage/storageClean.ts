import type { StorageCategoryId, StorageCleanResult } from "@intentic/sandbox-contract/schemas/metrics";
import { t } from "@intentic/ui/i18n";
import type { SandboxRpc } from "../../../../client/sandbox/sandboxRpc";
import { useSandboxScope } from "../../../../client/sandbox/scope/useSandboxScope";
import type { NoticeModel } from "@intentic/ui";
import { operationKey, type OperationView, useOperation } from "../../../../workbench/operations/operations";
import { storageCategoryLabel } from "./storageCategories";

// The one clean of the sandbox's storage, whoever presses it: the Disk card (one category from its page, several ticked
// in its clean-up list) and the disk-pressure surfaces (the attention row, the phone menu, the getting-started errand),
// which clean the settled checkouts' build output. They share one ledger run, so a clean started from either holds the
// other's buttons, and the card opened afterwards says what went. The run is started only here, so it always holds the
// same thing, a result per category cleaned: when the pressure surfaces stored their single result under the same key
// and the card then read it as a list, saying what the clean freed threw instead.

// The tag of a run over several checkouts, or several categories, at once: every press waits on it.
export const PRESSING_MANY = `*`;

// The ledger's key for the clean, typed: whoever reads or starts it holds a result per category, so a caller filing
// another shape here no longer compiles.
const STORAGE_CLEAN = operationKey<readonly StorageCleanResult[]>()(() => `sandbox/storage/clean`);

// Each category in turn, the daemon's own clean for each; the first refusal ends the run, and says why. Aimed through the
// caller's scope, read at the press, so a clean keeps going to the sandbox it was pressed in.
const cleanEach = async (rpc: SandboxRpc, categories: readonly StorageCategoryId[]): Promise<StorageCleanResult[]> => {
    const results: StorageCleanResult[] = [];
    for (const category of categories) {
        results.push(await rpc.system.cleanStorage({ category }, { context: { deadline: false } }));
    }
    return results;
};

export interface StorageClean {
    readonly cleaning: OperationView<readonly StorageCleanResult[], NoticeModel>;
    /** Cleans `categories` one after another in one run. Answers false, having done nothing, while a clean already runs. */
    readonly clean: (categories: readonly StorageCategoryId[]) => Promise<boolean>;
}

export const useStorageClean = (): StorageClean => {
    const cleaning = useOperation(STORAGE_CLEAN());
    const scope = useSandboxScope();
    const clean = async (categories: readonly StorageCategoryId[]): Promise<boolean> => {
        const [first] = categories;
        if (first === undefined) {
            return false;
        }
        const { rpc } = scope;
        const label = categories.length === 1 ? storageCategoryLabel(first) : t(`sandbox.useSandboxStorage.categories`, { count: categories.length }, categories.length);
        const started = await cleaning.start({
            what: t(`sandbox.useSandboxStorage.cleaning`, { category: label }),
            tag: categories.length === 1 ? first : PRESSING_MANY,
            failed: t(`sandbox.useSandboxStorage.couldntClean`, { category: label }),
            task: () => cleanEach(rpc, categories),
        });
        return started.kind !== `refused`;
    };
    return { cleaning, clean };
};
