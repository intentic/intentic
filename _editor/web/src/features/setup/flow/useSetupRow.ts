import type { SandboxSummary, SetupReport } from "@intentic/api-contract";
import type { NoticeModel } from "@intentic/ui";
import { noticeFrom } from "@intentic/ui/async";
import { t } from "@intentic/ui/i18n";
import { ref, watch } from "vue";
import { track } from "../../../app/analytics";
import type { useSandbox } from "../../../client/sandbox/useSandbox";
import { autoSandboxName } from "../../../client/sandbox/sandboxName";
import { doneSettingUp, followSettingUp } from "../../../models/sandbox/live/settingUp";

// The sandbox row this visit sets up, and what the registry has said about it since: its code redeemed, the machine's
// account of its run, the daemon's own check-ins. Created unasked on arrival, a row minted here is a draft the page
// discards on leaving until some act commits it.

type SandboxStore = ReturnType<typeof useSandbox>;

export interface SetupRowHost {
    readonly sandbox: Pick<SandboxStore, `sandboxes` | `create` | `select` | `remove`>;
    // Opens the workspace once the row is selected.
    readonly enter: () => Promise<void>;
    // What the reported-in row still needs before its workspace opens (a hosted project's folder handed to the app);
    // false keeps this page, and the registry watch's next reading connects again.
    readonly handOff?: ((id: string) => Promise<boolean>) | undefined;
    // What a row minted here is named after: the folder a project setup is for. A row found rather than made keeps its
    // own name.
    readonly name?: string | undefined;
}

export const useSetupRow = ({ sandbox, enter, handOff, name }: SetupRowHost) => {
    // Null while the arrival's create is in flight, or after it failed.
    const created = ref<SandboxSummary | null>(null);
    // Arrived on an existing sandbox (named in the URL, or the one unfinished) rather than one created now.
    const resuming = ref(false);
    // Minted by this visit, so a discardable draft; a resumed row is someone's unfinished errand.
    const createdHere = ref(false);
    // Setup ran to the end; set explicitly, since `created.lastSeenAt` may still be stale on exit.
    const finished = ref(false);
    const creating = ref(false);
    const error = ref<NoticeModel | null>(null);
    // `lastSeenAt` marks the daemon's last boot, not a heartbeat: a check-in counts once it moves past this.
    const baseline = ref<string | null>(null);
    // Server-side proof the command ran; cleared each mint, so a value always describes the command on screen.
    const claimedAt = ref<string | null>(null);
    // The machine's account of its run, staged with fixes on failure.
    const report = ref<SetupReport | null>(null);
    const bootReport = ref<SandboxSummary[`bootReport`]>(null);
    const announceRefusal = ref<SandboxSummary[`announceRefusal`]>(null);
    // Whether the daemon has ever checked in, read off the poll rather than off `created` for the same reason.
    const announced = ref(false);
    // When the registry last answered about this row (ms); undefined before it has. Nothing above is known past it.
    const readAt = ref<number>();

    const rebase = (): void => {
        baseline.value = created.value?.lastSeenAt ?? null;
    };
    watch(() => created.value?.id, rebase, { immediate: true });
    // Being set up here until its check-in is counted: product analytics may count its milestones meanwhile.
    followSettingUp(() => (finished.value ? undefined : created.value?.id));

    // Creates the sandbox (minting its token) under the next free name.
    const autoCreate = async (): Promise<void> => {
        if (creating.value) {
            return;
        }
        creating.value = true;
        error.value = null;
        try {
            const taken = sandbox.sandboxes.value.map((entry) => entry.name);
            created.value = await sandbox.create(autoSandboxName(taken, name));
            // Minted here, agreed to by nobody: from this instant it is a draft the discard rule owns.
            createdHere.value = true;
        } catch (err) {
            error.value = noticeFrom(err, t(`setup.setup.couldNotCreateSandbox`));
        } finally {
            creating.value = false;
        }
    };

    // Onboarding's make-or-break milestone, polled or attached. Selects the row explicitly: `reconcileActive` may have
    // moved the selection away while this page waited, and the hand-off speaks to the selected sandbox.
    const connected = async (id: string, detail: { readonly attached?: true } = {}): Promise<void> => {
        sandbox.select(id);
        if (handOff !== undefined && !(await handOff(id))) {
            return;
        }
        track(`sandbox_connected`, { resuming: resuming.value, machine: (created.value?.hosted ?? null) === null ? `own` : `hosted`, ...detail });
        finished.value = true;
        await enter();
    };

    // Deletes the draft this visit minted, and its tunnel, unless an act committed it: given up, so no longer set up here.
    // Never rejects; most callers are already leaving and let it run, and only signing out waits, since the delete needs
    // the session it is ending. A row outliving a failed delete is what the switcher's unfinished section catches.
    const discardDraft = async (committed: boolean): Promise<void> => {
        const draft = created.value;
        if (draft === null || !createdHere.value || committed) {
            return;
        }
        createdHere.value = false;
        created.value = null;
        doneSettingUp(draft.id);
        await sandbox.remove(draft.id).catch((failure: unknown) => console.warn(`setup: discarding draft sandbox ${draft.id} failed`, failure));
    };

    // A new machine is expected on the row: what the old one said about itself no longer describes it.
    const forgetBoot = (): void => {
        bootReport.value = null;
        announceRefusal.value = null;
        announced.value = false;
    };

    // Walks away from this row for another; a draft goes through `discardDraft` first.
    const forget = (): void => {
        resuming.value = false;
        created.value = null;
        error.value = null;
        claimedAt.value = null;
    };

    return {
        created,
        resuming,
        createdHere,
        finished,
        creating,
        error,
        baseline,
        claimedAt,
        report,
        bootReport,
        announceRefusal,
        announced,
        readAt,
        autoCreate,
        connected,
        discardDraft,
        forgetBoot,
        forget,
    };
};

export type SetupRow = ReturnType<typeof useSetupRow>;
