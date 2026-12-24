import type { ModelPin } from "@intentic/sandbox-contract/schemas/agent";
import { modelPinKey, pinnedAccount } from "@intentic/sandbox-contract/models/model-pins";
import { computed, type ComputedRef } from "vue";
import type { JobKind } from "../../../../models/conversations/accounts/modelPickerState";
import { pinKnobSummary } from "../../../../models/providers/pickerRunSettings";
import { type DescribedPin, describePin } from "../../../../models/providers/modelPins";

export { pinKnobSummary };

// One editor (add, re-point, promote, remove) over every pinned-model list; lists differ only in how an entry is stored
// (a key string vs. a full ModelPin), each declaring its own encode/decode. Uses read/write rather than a settings key
// since some lists resolve through their own composables and must draw entries as written, not as resolved.

// One row of a list, exactly as `<ModelPinList>` takes it: the pin as written, described, with its place in the order.
export type PinnedEntry = DescribedPin & {
    readonly key: string;
    readonly index: number;
    readonly pin: ModelPin | undefined;
    readonly detail?: string | undefined;
};

export interface PinnedList {
    // Whether entries carry their own run settings, read by the picker to decide whether to draw knobs.
    readonly knobs: boolean;
    // Whether an entry may name the account that pays (a setup's), read by the picker to offer the accounts.
    readonly accounts: boolean;
    // Whether every job this list feeds is a one-shot helper, the only kind a helper-only model may be pinned to. Read as
    // the jobs stand, like the next: one is dragged onto a list long after the list was made.
    readonly helperJobs: ComputedRef<boolean>;
    // What the jobs this list feeds take beside text, so a model that does only that may be pinned to it.
    readonly kinds: ComputedRef<readonly JobKind[]>;
    readonly entries: ComputedRef<readonly PinnedEntry[]>;
    // Every entry already in the list, so the picker can offer it without letting one be pinned twice. An entry naming
    // its account takes nothing: the same model on any account, or on another, is an entry of its own.
    readonly taken: ComputedRef<readonly string[]>;
    readonly apply: (index: number | undefined, pin: ModelPin) => void;
    readonly remove: (index: number) => void;
    readonly promote: (index: number) => void;
}

export function pinnedList<T>(list: {
    readonly read: () => readonly T[];
    readonly write: (entries: readonly T[]) => void;
    readonly decode: (entry: T) => ModelPin | undefined;
    readonly encode: (pin: ModelPin) => T;
    // What an entry says about how it runs, beside its name; only set fields are named, so defaults read as bare.
    readonly detail?: (pin: ModelPin) => string | undefined;
    readonly knobs?: boolean;
    readonly accounts?: boolean;
    readonly helperJobs?: () => boolean;
    readonly kinds?: () => readonly JobKind[];
}): PinnedList {
    const entries = computed<readonly PinnedEntry[]>(() => {
        const seen = new Map<string, number>();
        return list.read().map((stored, index) => {
            const pin = list.decode(stored);
            const described = describePin(pin, String(stored));
            // A row's identity is the model it names, never its words: the label moves when a provider's catalog lands
            // (the picker refreshes them all on open), and a row keyed on it was redrawn under its own open picker, which
            // lost its anchor and shut, so the press that opened it read as doing nothing. Counted, so a list that holds
            // one model twice still keys each row apart.
            const name = pin === undefined ? `raw:${String(stored)}` : modelPinKey(pin);
            const repeat = seen.get(name) ?? 0;
            seen.set(name, repeat + 1);
            return {
                key: repeat === 0 ? name : `${name}#${repeat}`,
                index,
                pin,
                detail: pin === undefined ? undefined : list.detail?.(pin),
                ...described,
            };
        });
    });
    return {
        knobs: list.knobs === true,
        accounts: list.accounts === true,
        helperJobs: computed(() => list.helperJobs?.() === true),
        kinds: computed(() => list.kinds?.() ?? []),
        entries,
        taken: computed(() =>
            entries.value.flatMap((entry) => (entry.choice === undefined || pinnedAccount(entry.choice) !== undefined ? [] : [modelPinKey(entry.choice)])),
        ),
        // Adding appends; re-pointing replaces the entry in place, since its position is part of what was said.
        apply: (index, pin) => {
            const stored = list.encode(pin);
            const current = list.read();
            list.write(index === undefined ? [...current, stored] : current.map((held, at) => (at === index ? stored : held)));
        },
        // Emptying isn't a broken state, it's how a row returns to its own default; no confirmation needed.
        remove: (index) => list.write(list.read().filter((_, at) => at !== index)),
        // Moves up only, and only if there's room to: with the full list visible, repeating that covers every
        // reordering need.
        promote: (index) => {
            const held = [...list.read()];
            const [moved] = held.splice(index, 1);
            held.splice(index - 1, 0, moved!);
            list.write(held);
        },
    };
}

