import type { CapabilityCatalogEntry } from "@intentic/capability-catalog";
import type { NoticeModel } from "@intentic/ui";
import { noticeFrom } from "@intentic/ui/async";
import { t } from "@intentic/ui/i18n";
import { computed, onScopeDispose, ref, shallowRef, watch } from "vue";
import { useAccess } from "../../../../client/sandbox/access/useAccess";
import { buildConfig, type FormValues, seedValues } from "../../../../models/capabilities/form";
import { catalogEntries } from "../../../../models/capabilities/tiles";
import { useCapabilities } from "../../../../models/capabilities/useCapabilities";
import { useExtensions } from "../../../../models/extensions/useExtensions";
import { useGuardrails } from "../../../../models/sandbox/guardrails/useGuardrails";
import { hostPresets, matchHostPreset, withNewDeviceGrants } from "../../../capabilities/model/previews";
import { addsUnderWay, beginAdd, type DeviceAdd, dropAdd, leaveAdd, useAddedPeers } from "./deviceAdds";
import { deviceKinds, draftCard } from "./deviceKinds";

// ADDING A DEVICE, from the kind that was picked to the device under its own name. Three steps, each the only thing asked
// at its moment: which kind, what to do on it, and it is here (AddDeviceDialog.vue draws them). What the Connections page
// asks before any of it, a name and fourteen switches, is not asked: the card is made as the kind is picked, with what a
// new computer opens with, and takes the device's own name once it has said one.
//
// This is the dialog's half: what it is on, and the answers given in it. What becomes of an add once it is left, or the
// device is in, outlives the page and is deviceAdds.ts's.

export function useAddDevice() {
    const { can } = useAccess();
    const { capabilities, add } = useCapabilities();
    const { enabled } = useExtensions();
    const guardrails = useGuardrails();
    const { ownName, onIntenticOs } = useAddedPeers();

    const mayAdd = computed(() => can(`capabilities.add`) && can(`peers.pairHost`));
    const kinds = computed(() => deviceKinds(catalogEntries(enabled.value, capabilities.value)));

    const shown = ref(false);
    // The device the dialog is on, through to its arrival.
    const draft = shallowRef<DeviceAdd>();
    // Its card is written, so a pairing can be minted for it.
    const ready = ref(false);
    const answers = ref<FormValues>({});
    const error = ref<NoticeModel>();
    const added = computed(() => (draft.value?.stands === `in` ? draft.value : undefined));

    const step = computed(() => (draft.value === undefined ? (`kind` as const) : added.value === undefined ? (`pair` as const) : (`added` as const)));

    const save = ({ entry, id }: DeviceAdd, values: FormValues): Promise<void> => add({ id, kind: entry.kind, config: buildConfig(entry, values) });

    const pick = async (entry: CapabilityCatalogEntry): Promise<void> => {
        error.value = undefined;
        const { id, fresh } = draftCard(entry, capabilities.value, addsUnderWay());
        const picked = beginAdd({ entry, id, made: fresh });
        const held = capabilities.value.find((card) => card.id === id);
        const seeded = seedValues(entry, held?.config, {});
        answers.value =
            fresh && entry.kind === `device` && guardrails.decide(`capabilities.deviceDefaults`)?.rule === `allow`
                ? withNewDeviceGrants(seeded, {})
                : seeded;
        draft.value = picked;
        ready.value = !fresh;
        if (!fresh) {
            return;
        }
        const made = save(picked, answers.value);
        picked.written = made.catch(() => undefined);
        try {
            await made;
        } catch (caught) {
            if (draft.value === picked) {
                draft.value = undefined;
                dropAdd(picked);
                error.value = noticeFrom(caught, t(`sandbox.addDevice.couldNotStart`));
            }
            return;
        }
        ready.value = draft.value === picked;
    };

    const leave = (): void => {
        if (draft.value !== undefined) {
            leaveAdd(draft.value);
        }
        draft.value = undefined;
        ready.value = false;
    };
    const open = computed({
        get: () => shown.value,
        set: (next: boolean) => {
            shown.value = next;
            if (!next) {
                leave();
            }
        },
    });
    /** Opens the dialog, on the kind already chosen where one was pressed. */
    const start = (entry?: CapabilityCatalogEntry): void => {
        leave();
        error.value = undefined;
        shown.value = true;
        if (entry !== undefined) {
            void pick(entry);
        }
    };
    const back = (): void => start();

    // What an agent may do on a new computer, as the one question worth asking before it connects: everything, or only look.
    // A mix is offered while the card holds one and never as something to switch to: a switch at a time is its page's.
    const access = computed({
        get: () => matchHostPreset(answers.value) ?? ``,
        set: (key: string) => void answer(key),
    });
    const accessChoices = computed(() => [
        ...hostPresets()
            .toReversed()
            .map(({ key, label }) => ({ value: key, label })),
        ...(matchHostPreset(answers.value) === undefined ? [{ value: ``, label: t(`capabilities.hostAccess.custom`) }] : []),
    ]);
    const answer = async (key: string): Promise<void> => {
        const preset = hostPresets().find((candidate) => candidate.key === key);
        const on = draft.value;
        if (preset === undefined || on === undefined) {
            return;
        }
        const before = answers.value;
        const next = { ...before, ...preset.grants };
        answers.value = next;
        error.value = undefined;
        // One write at a time: an answer changed while the card is still being made is sent after it.
        const sent = on.written.then(() => save(on, next));
        on.written = sent.catch(() => undefined);
        try {
            await sent;
        } catch (caught) {
            if (draft.value === on && answers.value === next) {
                answers.value = before;
                error.value = noticeFrom(caught, t(`sandbox.addDevice.couldNotSetAccess`));
            }
        }
    };

    // A PC that turns out to run Intentic OS was set to Observe as it connected, whatever its card was made with, so the
    // question is asked again where it is announced.
    const askedAgain = computed(() => added.value !== undefined && onIntenticOs(added.value));
    watch(askedAgain, (again) => {
        if (again) {
            answers.value = { ...answers.value, ...hostPresets().find(({ key }) => key === `observe`)?.grants };
        }
    });

    // The reader has what they came for, so leaving is closing a window and gives nothing up.
    const taken = computed(() => draft.value?.handed !== undefined);
    const handed = (what: `pairing` | `standing`): void => {
        if (draft.value !== undefined && draft.value.handed !== `standing`) {
            draft.value.handed = what;
        }
    };

    // Leaving the page is leaving the dialog.
    onScopeDispose(leave);

    return {
        mayAdd,
        kinds,
        open,
        start,
        back,
        step,
        draft,
        ready,
        error,
        answers,
        access,
        accessChoices,
        handed,
        taken,
        added,
        askedAgain,
        ownName,
        pick,
    };
}

export type AddDevice = ReturnType<typeof useAddDevice>;
