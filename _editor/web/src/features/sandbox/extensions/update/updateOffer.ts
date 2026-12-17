import { extensionIdOf } from "@intentic/extension-manifest";
import type { ExtensionSummary } from "@intentic/sandbox-contract/schemas/extension-updates";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { useOperation, useOperationProgress } from "../../../../workbench/operations/operations";
import { drawerScope, extensionBusy, previewKey } from "../extensionWork";
import { useExtensionUpdates } from "../useExtensionUpdates";

// The release on offer for one installed extension, shared by the three places its page draws it: the Update button
// beside the name, the offer under it (what changes, how far the apply is), and the alerts (a failure, a rebuild still
// owed). One press updates. The page reads the release as it opens, so what it would approve is on screen before the
// press and the button is named for it; a press before that read is back waits for it, takes a release that asks for
// nothing new at once, and stops on one that does, which then reads "Approve & update" over what it asks for.
//
// Both steps are in the operations ledger under the extension's id (extensionWork.ts), not in a component: leaving the
// page while the daemon fetches and builds must not lose the apply, and coming back has to show it still running.

type Previewed = Awaited<ReturnType<ReturnType<typeof useExtensionUpdates>[`previewUpdate`]>>;
type Applied = Awaited<ReturnType<ReturnType<typeof useExtensionUpdates>[`apply`]>>;

/** Whether `read` is of the release `offered`: one ref may be the other's abbreviation. */
const sameRelease = (read: string, offered: string): boolean => read.startsWith(offered) || offered.startsWith(read);

export function useUpdateOffer(extension: () => ExtensionSummary) {
    const t = useT();
    const { previewUpdate, apply: applyUpdate } = useExtensionUpdates();

    const offer = computed(() => extension().update);
    const staging = useOperation<Previewed>(() => previewKey(extension().id));
    const applying = useOperation<Applied>(() => `${drawerScope(extension().id)}/update/apply`);

    // Only a read of the release on offer now: one of a release since replaced is not what Update would take.
    const preview = computed(() => {
        const read = staging.value.value;
        const current = offer.value;
        return read !== undefined && current !== undefined && sameRelease(read.ref, current.ref) ? read : undefined;
    });
    const added = computed(() => preview.value?.powers.added ?? []);

    // Anything under way on this extension, from this page, the list's switch or Browse: one at a time.
    const busy = computed(() => extensionBusy(extension().id, extensionIdOf(extension().manifest)));

    const failed = (): string => t(`sandbox.extensionUpdateOffer.didntWork`);

    // A read of a staged clone, drawn where the offer is, so it raises no receipt. A press while the page's own read is
    // out joins it rather than starting a second clone.
    const stage = () =>
        staging.run({
            what: t(`sandbox.extensionUpdateOffer.reviewing`, { id: extension().id }),
            quiet: true,
            busy: `coalesce`,
            failed: failed(),
            task: () => previewUpdate(extension().id),
        });

    // Applying reloads the host so this browser runs the new code (useExtensionUpdates). The staged read is spent once
    // the update lands, so it goes with the apply.
    const apply = async (ref: string): Promise<void> => {
        await applying.run({
            what: t(`sandbox.extensionUpdateOffer.updating`, { id: extension().id }),
            done: () => t(`sandbox.extensionUpdateOffer.updated`, { id: extension().id }),
            failed: failed(),
            task: async () => {
                const applied = await applyUpdate(extension().id, ref);
                staging.dismiss();
                return applied;
            },
        });
    };

    const update = async (): Promise<void> => {
        if (busy.value || offer.value === undefined) {
            return;
        }
        if (preview.value !== undefined) {
            await apply(preview.value.ref);
            return;
        }
        const run = await stage();
        const read = run?.state === `done` ? run.value : undefined;
        // Nothing read, or something new to say yes to: the offer now shows it, under a button named for it.
        if (read === undefined || read.powers.added.length > 0 || !read.compatible) {
            return;
        }
        await apply(read.ref);
    };

    // Named for what the press means: growing powers makes it an approval, and a release this app can't run an override.
    const label = computed(() => {
        if (added.value.length > 0) {
            return t(`sandbox.extensionUpdateOffer.approveAndUpdate`);
        }
        return preview.value?.compatible === false ? t(`sandbox.extensionUpdateOffer.updateAnyway`) : t(`sandbox.extensionUpdateOffer.update`);
    });

    // How long the apply has run, for its bar: fetching and building a big extension takes minutes.
    const applyWait = useOperationProgress(() => (applying.busy.value ? applying.operation.value : undefined));

    return { offer, staging, applying, preview, added, busy, stage, update, label, applyWait };
}
