import { forgetAfterSave, signInForm } from "../../models/capabilities/signIn/fieldSignIn";
import { probeCapability } from "../../models/capabilities/useCapabilities";
import { track } from "../../app/analytics";
import type { CapabilitySummary } from "@intentic/sandbox-contract/schemas/capabilities";
import type { AddCapabilityInput, CapabilityCatalogEntry } from "@intentic/capability-catalog";
import type { NoticeModel } from "@intentic/ui";
import { computed, getCurrentScope, onScopeDispose, type Ref, ref, watch } from "vue";
import { type OperationView, useOperation } from "../../workbench/operations/operations";
import { checksFirst, type ConnectRun } from "../../models/capabilities/connect/connectRun";
import type { CapabilityForm } from "./capabilityForm";
import { type ConnectionPress, connectionWrite } from "./model/connectionWrite";
import { rememberSecrets } from "./model/devSecrets";
import { buildConfig } from "../../models/capabilities/form";
import { type SaveContext, slotsOf } from "./kinds/kindSlots";
import type { ContributionOf } from "./model/effects";
import type { useSetupWalk } from "./setupWalk";

// The form's submit: one press is one write (model/connectionWrite.ts). Adding and editing are one streamed write, because
// the daemon's is one upsert; a kind's own checks and second write (the wallet's caps, to the platform) are its slots
// (kindSlots.ts); and a saved form either hands over the step it still waits on or moves on.

// What a saved form does next. A pending connection has not finished, so it hands over its missing step under its own
// row (an add's new row closes into the row it became, an edit's stays open); a saved edit closes its row; an add
// closes the new row into the list, or walks on to the next tile.
export type SubmitOutcome =
    | { readonly kind: `hand-off`; readonly added: CapabilitySummary; readonly closeRow: boolean }
    | { readonly kind: `close-edit` }
    | { readonly kind: `leave` };

const submitOutcome = (added: CapabilitySummary | undefined, wasEditing: boolean): SubmitOutcome => {
    if (added?.status.state === `pending`) {
        return { kind: `hand-off`, added, closeRow: !wasEditing };
    }
    return wasEditing ? { kind: `close-edit` } : { kind: `leave` };
};

export interface SubmitHost {
    readonly hosted?: Readonly<Ref<boolean>>;
    readonly preflight?: typeof probeCapability;
    readonly capture?: typeof track;
    readonly selected: Readonly<Ref<CapabilityCatalogEntry | undefined>>;
    readonly editing: Readonly<Ref<CapabilitySummary | undefined>>;
    readonly capabilities: Readonly<Ref<readonly CapabilitySummary[]>>;
    readonly form: Pick<
        CapabilityForm,
        `answers` | `values` | `keptSecrets` | `savedName` | `attempted` | `canSubmit` | `touchAll` | `refuse` | `pressed` | `unpressed` | `heardWho` | `reseed` | `settled`
    >;
    // How a connector's manifest says its service is asked; without it only the kinds asked by protocol are.
    readonly contributionOf?: ContributionOf;
    // The streamed apply (useCapabilities.add): each frame as it arrives, throwing on an error frame.
    readonly add: (input: AddCapabilityInput, onLine?: (line: Record<string, unknown>) => void) => Promise<void>;
    // Inside the walk an add moves on to the next tile; outside it, the tile stays, showing the row the add became.
    readonly walk: Pick<ReturnType<typeof useSetupWalk>, `onwardFrom` | `leaveTile`> & { readonly walking: Readonly<Ref<boolean>> };
    readonly handOff: (entry: CapabilityCatalogEntry, added: CapabilitySummary) => void;
    readonly stopEditing: () => void;
    // What the page says of a connection that just landed, on the row it became.
    readonly connected?: (run: ConnectRun) => void;
    readonly error: Ref<NoticeModel | null>;
    // Whether the reader owns this sandbox: the wallet's caps go to the platform as the signed-in account's, and the
    // signer spends the OWNER's wallet, so a member's save would cap a wallet of their own that pays for nothing here.
    readonly ownsSandbox: Readonly<Ref<boolean>>;
}

// THE SAVE IS THE TILE'S, NOT THE PAGE'S. An install can take minutes and the daemon refuses a second write over one
// still applying, so the write and how it ended live in the operations ledger under the tile: a reader who opens
// another view mid-install comes back to the button still busy, and to the refusal if it failed. What the form does
// next (hand over a pending step, close an edit, move on) is the page's, and happens only where the page that pressed
// is still showing that tile.
export const saveKey = (entry: string): string => `capabilities/${entry}/save`;

// What a kind's own checks before and after the write read, with the daemon's preflight and the analytics capture
// unless a suite hands its own.
const saveContext = (host: SubmitHost): SaveContext => ({
    hosted: host.hosted?.value ?? false,
    ownsSandbox: host.ownsSandbox.value,
    preflight: host.preflight ?? probeCapability,
    capture: host.capture ?? track,
});

/** One press on a form: `anyway` skips the question the service just answered no to. */
export interface SubmitPress {
    readonly anyway?: boolean;
}

// Which form a save was pressed on, and what the service said no to. A page opened again mid-save, or another row opened
// meanwhile, holds other answers, so the save neither locks that form nor closes its row when it lands.
const usePressedForm = ({ selected, editing, form }: SubmitHost, save: OperationView<void, NoticeModel, ConnectRun>) => {
    const pressedHere = ref(false);
    // The answers the service said no to: pressing on with the same ones is the reader's "anyway".
    const refusedWith = ref<string>();
    let showing = true;
    if (getCurrentScope() !== undefined) {
        onScopeDispose(() => {
            showing = false;
        });
    }
    const forget = (): void => {
        refusedWith.value = undefined;
        if (save.failure.value !== undefined) {
            save.dismiss();
        }
    };
    // A failure belongs to the row it was raised in; opening another one starts clean.
    watch([() => selected.value?.id, () => editing.value?.id], ([tile], [before]) => {
        pressedHere.value = false;
        refusedWith.value = undefined;
        if (tile === before) {
            forget();
        }
    });
    // A refused credential is put right by typing another: the refusal goes with the answers it was about.
    watch(form.answers, (now) => {
        if (refusedWith.value !== undefined && now !== refusedWith.value) {
            forget();
        }
    });
    return {
        pressedHere,
        /** Pressed on this tile's open form: answers whether that form is still the one on screen. */
        press: (entry: string): (() => boolean) => {
            pressedHere.value = true;
            refusedWith.value = undefined;
            return () => showing && selected.value?.id === entry && pressedHere.value;
        },
        saidNo: (answers: string): void => {
            refusedWith.value = answers;
        },
        /** The service said no to exactly what the form still holds. */
        refused: computed(() => refusedWith.value !== undefined && refusedWith.value === form.answers.value),
    };
};

// What the page that pressed does once the write landed, while it still shows that tile and that row.
const moveOn = ({ handOff, stopEditing, walk }: SubmitHost, entry: CapabilityCatalogEntry, outcome: SubmitOutcome, next: string | undefined): void => {
    if (outcome.kind === `hand-off`) {
        handOff(entry, outcome.added);
        if (outcome.closeRow) {
            stopEditing();
        }
        return;
    }
    if (outcome.kind === `close-edit` || !walk.walking.value) {
        stopEditing();
        return;
    }
    walk.leaveTile(next);
};

// Everything the write needs, taken now; undefined where the form or the kind says no before anything is asked.
const pressOf = (host: SubmitHost, entry: CapabilityCatalogEntry, anyway: boolean): Omit<ConnectionPress, `heard`> | undefined => {
    const { form, editing, error, add } = host;
    form.touchAll();
    if (!form.canSubmit.value) {
        form.refuse(entry);
        return undefined;
    }
    const context = saveContext(host);
    // Refused before either write, so the tile never shows caps the signer does not enforce.
    error.value = slotsOf(entry.kind).refuseSave?.(context) ?? null;
    if (error.value !== null) {
        return undefined;
    }
    const answered = { ...form.values };
    const forgetSignIns = forgetAfterSave(signInForm(entry.id, editing.value?.id));
    return {
        entry,
        id: form.savedName.value,
        config: buildConfig(entry, form.values, form.keptSecrets.value),
        // Read BEFORE the write: a one-per-sandbox tile connected for the first time becomes an edit the moment it lands.
        wasEditing: editing.value !== undefined,
        checks: !anyway && checksFirst(entry.kind, host.contributionOf?.(entry.kind, entry.id)),
        context,
        add,
        // The daemon lists the connection once it is stored, before the add's stream ends: the form's own name is no
        // collision while it writes, nor after it landed, until the page moves on.
        writing: form.pressed,
        written: () => {
            forgetSignIns();
            rememberSecrets(entry, answered);
        },
    };
};

export const useCapabilitySubmit = (host: SubmitHost) => {
    const { selected, editing, capabilities, form, walk } = host;
    const save = useOperation<void, NoticeModel, ConnectRun>(() => saveKey(selected.value?.id ?? ``));
    const { pressedHere, press, saidNo, refused } = usePressedForm(host, save);

    const submit = async ({ anyway = false }: SubmitPress = {}): Promise<void> => {
        const entry = selected.value;
        const pressed = entry === undefined || save.busy.value ? undefined : pressOf(host, entry, anyway);
        if (entry === undefined || pressed === undefined) {
            return;
        }
        const answers = form.answers.value;
        // Decided against the walk's queue before this add removes the tile from it.
        const next = walk.onwardFrom(entry);
        const here = press(entry.id);
        const write = connectionWrite({
            ...pressed,
            heard: (who) => {
                if (!here()) {
                    return pressed.id;
                }
                form.heardWho(entry, who);
                return form.savedName.value;
            },
        });
        const ended = await save.run(write.options);
        const run = write.run();
        if (ended?.state !== `done`) {
            form.unpressed(run.id);
            // Asked and answered no, over the answers still in the form.
            if (ended?.progress?.step === `check` && here()) {
                saidNo(answers);
            }
            return;
        }
        if (here()) {
            form.attempted.value = false;
            form.settled();
            host.connected?.(run);
            const added = capabilities.value.find((capability) => capability.id === run.id);
            moveOn(host, entry, submitOutcome(added, pressed.wasEditing), next);
        }
    };

    // The save on this tile, running or failed and not yet put right; none once it landed.
    const run = computed(() => (save.operation.value?.state === `done` ? undefined : save.operation.value?.progress));
    // Whether that save is the one the open form asks about: a new connection's, or the one whose row is open.
    const ofForm = computed(() => run.value !== undefined && (run.value.adding ? editing.value === undefined : run.value.id === editing.value?.id));
    // Running over the open form, which did not press it: the page was opened again mid-save, and its boxes hold what was
    // stored before. It is not drawn, and is filled again from what the save left.
    const unseen = computed(() => save.busy.value && ofForm.value && !pressedHere.value);
    watch(unseen, (now) => {
        if (!now && editing.value !== undefined) {
            form.reseed();
        }
    });

    return {
        submit,
        submitting: save.busy,
        failure: save.failure,
        run,
        // Running, over the form on screen: it locks, and its steps stand where its buttons were.
        locking: computed(() => save.busy.value && ofForm.value && pressedHere.value),
        unseen,
        // The failure the form on screen draws at its foot; elsewhere the page says it.
        failedHere: computed(() => (ofForm.value ? save.failure.value : undefined)),
        refused,
        lines: save.lines,
        // How long the write still running has run: an install takes minutes.
        meter: save.meter,
    };
};
