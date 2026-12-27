import type { AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import type { FleetCapacity } from "@intentic/sandbox-contract/models/plan-pools";
import { t } from "@intentic/ui/i18n";
import { computed } from "vue";
import { computerAgents } from "../../../client/sandbox/useDaemonRoutes";
import { accessBadge, accessKnown, anyProviderReady, nothingShared, providerReady, providerRunnable, withheldBadge } from "../../providers/access";
import { providerWithheld, spentModels } from "../../providers/aiReach";
import { type ComputerHarness, computerHarness, computerHarnesses, harnessesListed } from "../../providers/computer/computerHarnesses";
import { type ModelOption, providerModels, writesText } from "../../providers/providerCatalog";
import {
    entriesOf,
    isOlderEntry,
    type JobKind,
    jobEntries,
    lanesOf,
    offeredProviders,
    type PickerEntry,
    type PickerLane,
    pickerEntries,
    READINESS,
    type Readiness,
} from "./modelPickerState";

/* WHERE THE MODEL PICKER'S PROVIDERS COME FROM (2026-11-25). In a sandbox they are the vendors it can be connected to, each
   with its catalogue, its price while not connected and its accounts. In a folder window where this computer runs agents
   itself (local/agents/) they are the coding agents installed here, or that could be (Claude Code, Codex), each with the
   models it names itself, and what it needs before it can run: setting up, or its own sign-in. One picker draws either
   (features/chat/models/ModelPicker.vue), and so do the composer's `@` list and `/model`: these are the questions every one
   of them asks of the providers it offers, answered for the side the window is on. Until 2026-11-25 this computer had a
   picker of its own, with no search, no rail and no keyboard, and nothing about it read like a sandbox's. */

export interface PickerSource {
    /** Which side answers: a sandbox's vendors, or this computer's own coding agents. */
    readonly kind: `sandbox` | `computer`;
    /** Every provider offered, in order: the rail's chips and the list's sections. The conversation's own is always among them. */
    readonly offered: (active: AgentProvider) => readonly AgentProvider[];
    /** Those providers in lanes, a lane's label as its header says it. */
    readonly lanes: (providers: readonly AgentProvider[]) => readonly PickerLane[];
    /** Every model row across the offered providers. */
    readonly entries: () => readonly PickerEntry[];
    /** Whether the reader can run a turn on it: what folds the list, dims a rail chip, and with `spent` orders every row (readinessOf). */
    readonly runnable: (provider: AgentProvider) => boolean;
    /** Set where no account of the reader's can serve the row now, with when one is back: it comes back on its own. */
    readonly spent: (entry: PickerEntry) => SpentRow | undefined;
    /** Whether its rows are locked until something is done for it: connecting it, or setting the coding agent up. */
    readonly locked: (provider: AgentProvider) => boolean;
    /** The chip a lane wears while it cannot run: what it costs, what it still needs, or that it is not the reader's. */
    readonly chip: (provider: AgentProvider) => string | undefined;
    /** A version its family has moved past, which the row says and search sinks. */
    readonly older: (entry: PickerEntry) => boolean;
    /** Known, and nothing at all can run: the way to something that can leads the list. */
    readonly nothingRunnable: () => boolean;
    /** Something is connected and none of it is the reader's: the way on is the owner's grant, never connecting. */
    readonly nothingShared: () => boolean;
}

type SpentRow = FleetCapacity & { readonly kind: `spent` };

/** What stands between a row and a turn on it: the first thing every list of models is ordered by (modelPickerState.ts). */
export const readinessOf = (source: Pick<PickerSource, "runnable" | "spent">, entry: PickerEntry): Readiness => {
    if (!source.runnable(entry.provider)) {
        return READINESS.refused;
    }
    return source.spent(entry) === undefined ? READINESS.now : READINESS.waiting;
};

// Judged for a side's rows at once, by the answer Usage left and the spawn listing read (aiReach.ts spentModels). Asked by
// the model and not the row's key: a row standing for a line is spent when the release it is at is.
const spentAmong = (entries: () => readonly PickerEntry[]): PickerSource[`spent`] => {
    const spent = computed(() => spentModels(entries()));
    return (entry) => spent.value.get(`${entry.provider}:${entry.value}`);
};

const sandboxSource: PickerSource = {
    kind: `sandbox`,
    offered: (active) => offeredProviders(active, providerRunnable),
    lanes: lanesOf,
    entries: () => pickerEntries.value,
    runnable: providerRunnable,
    spent: spentAmong(() => pickerEntries.value),
    locked: (provider) => !providerReady(provider) && !providerWithheld(provider),
    chip: (provider) => withheldBadge(provider) ?? accessBadge(provider),
    older: isOlderEntry,
    nothingRunnable: () => accessKnown.value && !anyProviderReady() && !nothingShared(),
    nothingShared,
};

/** A sandbox's providers for a list that feeds jobs taking `kinds`: the models served here that do only that, in their lanes. */
export const jobSource = (kinds: readonly JobKind[]): PickerSource => {
    const taken = computed(() => jobEntries.value.filter((entry) => entry.only !== undefined && kinds.includes(entry.only)));
    const serves = (provider: AgentProvider): boolean => taken.value.some((entry) => entry.provider === provider);
    const usable = (provider: AgentProvider): boolean => providerRunnable(provider) || (serves(provider) && !providerWithheld(provider));
    return {
        ...sandboxSource,
        offered: (active) => offeredProviders(active, usable, (provider) => writesText(provider) || serves(provider)),
        entries: () => [...pickerEntries.value, ...taken.value],
        runnable: usable,
    };
};

// A harness the model route does not answer for keeps its model to itself: one row, sent as no model at all.
const modelsOf = (harness: ComputerHarness): readonly ModelOption[] =>
    harness.asked ? (providerModels.value[harness.id] ?? []) : [{ label: harness.label, value: `` }];

const ready = (provider: AgentProvider): boolean => computerHarness(provider)?.standing === `ready`;

// Only a harness that runs lists rows: one that does not yet has no models to name, and says what it needs instead.
const computerEntries = (): readonly PickerEntry[] =>
    computerHarnesses.value.flatMap((harness) => (harness.standing === `ready` ? entriesOf(harness.id, modelsOf(harness)) : []));

const computerSource: PickerSource = {
    kind: `computer`,
    // The ones that can run first, then the rest, as the listing orders them; the conversation's own even where the
    // listing has dropped it, so its pick is still on the list.
    offered: (active) => {
        const listed = computerHarnesses.value.map((harness) => harness.id);
        return listed.includes(active) || active === `` ? listed : [active, ...listed];
    },
    // A lane per program, named as the program names itself (Claude Code, Codex, Gemini CLI), never as a vendor.
    lanes: (providers) => lanesOf(providers).map((lane) => ({ ...lane, label: computerHarness(lane.providers[0] ?? ``)?.label ?? lane.label })),
    entries: computerEntries,
    runnable: ready,
    spent: spentAmong(computerEntries),
    locked: (provider) => !ready(provider),
    chip: (provider) => {
        const standing = computerHarness(provider)?.standing;
        return standing === `setUp` ? t(`chat.computer.picker.notSetUp`) : standing === `signIn` ? t(`chat.computer.picker.signedOut`) : undefined;
    },
    // A harness's model ids are its own aliases (`default`, `opus`, `sonnet[1m]`), with no versions to compare.
    older: () => false,
    nothingRunnable: () => harnessesListed.value && !computerHarnesses.value.some((harness) => harness.standing === `ready`),
    nothingShared: () => false,
};

/** The source for the window's side: this computer's coding agents where it runs them, else the sandbox's providers. */
export const pickerSource = computed<PickerSource>(() => (computerAgents.value ? computerSource : sandboxSource));
