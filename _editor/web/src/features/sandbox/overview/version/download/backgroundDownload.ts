import { DEVICE_FEATURE_BACKGROUND_PREPARE, deviceSupports } from "@intentic/sandbox-contract/schemas/hosts";
import { type Device, hostRunningSandbox } from "@intentic/sandbox-contract/schemas/devices";
import { t } from "@intentic/ui/i18n";
import { computed, type ComputedRef, watch } from "vue";
import { storedValue, storeValue } from "../../../../../app/storage/browserStorage";
import { useSandbox } from "../../../../../client/sandbox/useSandbox";
import { rpcPrefix } from "../../../../../lib/queryKeys";
import { queryClient } from "../../../../../lib/queryPersistence";
import { manageDeviceSandbox, useDevices } from "../../../../../models/sandbox/devices/useDevices";
import { useSandboxVersion } from "../../../../../models/sandbox/useSandboxVersion";
import { operationKey } from "../../../../../workbench/operations/operationKeys";
import { dismissOperation, runOperation, useOperation } from "../../../../../workbench/operations/operations";
import { useUpdateOffer } from "../composeOffer";
import { type DownloadWanted, downloadWanted, mayStart } from "./updateDownload";

// THE NEXT UPDATE'S DOWNLOAD, ASKED FOR AS SOON AS IT IS ON OFFER. The machine agent's own timer downloads every running
// sandbox's next update within a few hours (auto-prepare.ts); an update on offer to somebody at the editor is the moment
// it is wanted now. So the session asks the machine that runs this sandbox for that same unattended download
// (`prepare-background`, which is `ic sandbox prepare --auto`: low disk is "not now", a pinned sandbox and the version it
// went back from are left alone). Only a connected machine whose agent says it can, once per release per half hour in
// this browser, and silently like the timer: a refusal, a skip or a failure leaves the card offering Update now, which
// downloads on its own.
//
// One of the session's runners (shell/editorRunners.ts), not the card's: the card used to ask from its own watch, so
// the ask went with the card and each window showing it asked again. The ask is a ledger run, which one window at a
// time may hold, and when it was made is kept in local storage, which every window of the browser reads.

/** The ask under way for one sandbox: the card draws a download starting from it. */
const DOWNLOAD_ASK = operationKey<void>()((slug: string) => `sandbox/update/download/${slug}`);

// The release last asked for and when, per sandbox: a newer release replaces it, so nothing piles up.
const askedKey = (slug: string): string => `intentic.update.download-asked.${slug}`;
const lastAsked = (wanted: DownloadWanted): number | undefined => {
    const [version, at] = (storedValue(askedKey(wanted.slug)) ?? ``).split(` `);
    const said = Number(at);
    return version === wanted.version && Number.isFinite(said) ? said : undefined;
};
const noteAsked = (wanted: DownloadWanted, at: number): void => storeValue(askedKey(wanted.slug), `${wanted.version} ${at}`);

/** What the runner reads and does, as arguments: startBackgroundDownload hands it the real ones. */
export interface DownloadSeams {
    /** The release this sandbox's machine should be downloading, while it should (updateDownload.ts downloadWanted). */
    readonly wanted: () => DownloadWanted | undefined;
    readonly devices: () => readonly Device[];
    /** Asks the machine for the unattended download. */
    readonly prepare: (hostId: string, slug: string) => Promise<unknown>;
    /** Re-reads what the sandbox says of its update. */
    readonly reread: () => void;
}

const ask = async (seams: DownloadSeams, hostId: string, wanted: DownloadWanted): Promise<void> => {
    const what = t(`sandbox.sandboxUpdateCard.downloadStarting`, { version: wanted.version });
    await runOperation(DOWNLOAD_ASK(wanted.slug), {
        what,
        quiet: true,
        // Never raised: the task keeps the timer's silence.
        failed: what,
        task: async () => {
            // Checked again inside the run, which holds the key: a window that lost the race to another finds its stamp.
            if (!mayStart(lastAsked(wanted), Date.now())) {
                return;
            }
            noteAsked(wanted, Date.now());
            try {
                await seams.prepare(hostId, wanted.slug);
            } catch {
                // allow(silent-catch): the timer's own rule. A refusal (an older sandbox, an agent switched off) or a failure is the timer's to retry, and the card still offers Update now, which downloads by itself.
            } finally {
                // Downloaded, current, or skipped: the card reads which from the sandbox rather than from this answer.
                seams.reread();
            }
        },
    });
    // Nothing to read once it has ended: the sandbox says what came of it.
    dismissOperation(DOWNLOAD_ASK(wanted.slug));
};

/** Asks whenever the download is wanted and the machine running the sandbox says it can download unattended. */
export const followDownloadWanted = (seams: DownloadSeams): void => {
    // The door the sandbox runs behind, by the one rule every "run it out there" path shares, and whether its agent
    // says it runs this op: the daemon refuses it to one that does not, so asking would only fail.
    const hostId = computed(() => {
        const devices = seams.devices();
        const id = hostRunningSandbox(devices, seams.wanted()?.slug);
        const door = id === undefined ? undefined : devices.find((device) => device.hostId === id);
        return deviceSupports(door?.facts, DEVICE_FEATURE_BACKGROUND_PREPARE) ? id : undefined;
    });
    // Compared as text, so a re-read that says the same thing asks nothing.
    const asking = computed(() => {
        const want = seams.wanted();
        return want === undefined || hostId.value === undefined ? undefined : `${hostId.value} ${want.slug} ${want.version}`;
    });
    watch(
        asking,
        () => {
            const want = seams.wanted();
            const id = hostId.value;
            if (want !== undefined && id !== undefined && mayStart(lastAsked(want), Date.now())) {
                void ask(seams, id, want);
            }
        },
        { immediate: true },
    );
};

/** The runner: the sandbox on screen, its offer read by the card's own rule. */
export const startBackgroundDownload = (): void => {
    const { updateStaged, preparing, slug, latest } = useSandboxVersion();
    const { active } = useSandbox();
    // Null, not absent, on a sandbox the platform does not run.
    const offer = useUpdateOffer(() => (active.value?.hosted ?? null) !== null);
    const wanted = computed(() =>
        downloadWanted(offer.value, { staged: updateStaged.value, preparing: preparing.value, slug: slug.value, latest: latest.value }),
    );
    const { devices } = useDevices({ poll: false });
    followDownloadWanted({
        wanted: () => wanted.value,
        devices: () => devices.value,
        prepare: (hostId, sandbox) => manageDeviceSandbox(hostId, sandbox, `prepare-background`),
        reread: () => void queryClient.invalidateQueries({ queryKey: rpcPrefix(`system.info`) }),
    });
};

/** What the card draws from: whether the ask is still out, before the machine says how far it got. */
export interface BackgroundDownload {
    readonly starting: ComputedRef<boolean>;
}

export function useBackgroundDownload(slug: () => string | undefined): BackgroundDownload {
    const run = useOperation(() => DOWNLOAD_ASK(slug() ?? ``));
    return { starting: computed(() => slug() !== undefined && run.busy.value) };
}
