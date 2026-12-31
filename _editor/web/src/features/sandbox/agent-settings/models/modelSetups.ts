import {
    freeSetupId,
    isPresetSetup,
    type ModelSetup,
    placedJobs,
    type PlacedJob,
    presetPins,
    roleSetupId,
    type SetupSettings,
    storedSetup,
    withJobsPlaced,
} from "@intentic/sandbox-contract/models/model-setups";
import { type ModelRole, PRESET_SETUPS, type PresetSetup, type WornRole } from "@intentic/sandbox-contract/models/model-roles";
import type { ModelPin } from "@intentic/sandbox-contract/schemas/agent";
import { modelPinKey, type ModelSource, pinnedAccount, readyChain, turnPins, withLatest } from "@intentic/sandbox-contract/models/model-pins";

// The Models page as data: every setup in the order the page draws it, the jobs on each, and the writes each press makes.
// Nothing here is held between visits; it is all read off the two settings (modelSetups, roleSetups) through the
// contract's own resolver, so the page draws what the daemon will run. The jobs are the daemon's list (useModelRoles.ts):
// the sandbox's own and its extensions'.

// A job as the page places it: its id and the setup it is suggested.
export type { PlacedJob };

export interface SetupView {
    readonly id: string;
    /** Set on the three every sandbox has. */
    readonly preset: PresetSetup | undefined;
    /** As stored; the page names a preset with none, and a setup of the owner's always has one. */
    readonly name: string | undefined;
    /** A preset still worked out from what is connected, rather than a list someone wrote. */
    readonly derived: boolean;
    /**
     * A derived list whose models are not all known yet (roleModel.ts catalogsReading): `pins` is empty until they are,
     * since a part of the list would be read as the whole of it, and an edit would save that part as the owner's own.
     */
    readonly reading: boolean;
    /** Each entry on the latest of its line naming the model that is today. */
    readonly pins: readonly ModelPin[];
    /** A preset's list as worked out from what is connected, written or not; nothing until that is read, or on a setup of the owner's. */
    readonly suggested: readonly ModelPin[] | undefined;
    /** In the catalog's order, then the roles on it (schemas/roles.ts roleJob). */
    readonly roles: readonly ModelRole[];
}

export interface SetupsView {
    readonly setups: readonly SetupView[];
    /** The jobs on no setup, which run on nothing: the list a job is dragged from. */
    readonly unassigned: readonly ModelRole[];
    /** The roles on no setup, by their jobs: nothing is owed for one, since a chat wearing it keeps the model it is on. */
    readonly following: readonly ModelRole[];
}

/**
 * The page's whole picture: the presets, cheapest first, then the owner's own in the order they were made, each with the
 * `jobs` on it that the page shows and the roles `worn` by conversations, which are placed the same way but suggested
 * nothing. `reading` while `sources` may still gain models.
 */
export function setupsView(
    settings: SetupSettings,
    sources: readonly ModelSource[],
    jobs: readonly PlacedJob[],
    worn: readonly Pick<WornRole, "id">[] = [],
    reading = false,
): SetupsView {
    const ids = jobs.map((job) => job.id);
    const wornIds = worn.map((role) => role.id);
    const placed = new Map<ModelRole, string | undefined>([
        ...jobs.map((job) => [job.id, roleSetupId(settings, job.id, job.setup)] as const),
        ...wornIds.map((id) => [id, roleSetupId(settings, id)] as const),
    ]);
    const rolesOn = (id: string): ModelRole[] => [...ids, ...wornIds].filter((role) => placed.get(role) === id);
    const onNone = (role: ModelRole): boolean => placed.get(role) === undefined;
    const presets = PRESET_SETUPS.map<SetupView>((preset) => {
        const stored = storedSetup(settings, preset);
        const suggested = reading ? undefined : presetPins(preset, sources);
        const derived = stored?.pins === undefined;
        return {
            id: preset,
            preset,
            name: stored?.name,
            derived,
            reading: derived && reading,
            pins: stored?.pins === undefined ? (suggested ?? []) : withLatest(stored.pins, sources),
            suggested,
            roles: rolesOn(preset),
        };
    });
    const seen = new Set<string>();
    const own = settings.modelSetups.flatMap<SetupView>((setup) => {
        if (isPresetSetup(setup.id) || seen.has(setup.id)) {
            return [];
        }
        seen.add(setup.id);
        return [{ id: setup.id, preset: undefined, name: setup.name, derived: false, reading: false, pins: withLatest(setup.pins ?? [], sources), suggested: undefined, roles: rolesOn(setup.id) }];
    });
    return { setups: [...presets, ...own], unassigned: ids.filter(onNone), following: wornIds.filter(onNone) };
}

/**
 * The entry a list is named by wherever it is offered as one model: the first that can answer a turn now, as a run would
 * walk the list, else the first written, which its reader is then told is not connected. Undefined for an empty list.
 */
export const leadPin = (pins: readonly ModelPin[], sources: readonly ModelSource[]): ModelPin | undefined => {
    const turns = turnPins(pins, sources);
    return readyChain(sources, turns)[0] ?? readyChain(sources, pins)[0] ?? turns[0] ?? pins[0];
};

/** A settings write: whole values, since the settings route merges only at the top level. */
export interface SetupsWrite {
    modelSetups?: ModelSetup[];
    roleSetups?: Record<string, string>;
}

/** A setup made by a press, and the write that makes it. */
export interface NewSetup {
    readonly id: string;
    readonly write: SetupsWrite;
}

const replaced = (settings: SetupSettings, id: string, change: (setup: ModelSetup) => ModelSetup | undefined): ModelSetup[] => {
    const exists = storedSetup(settings, id) !== undefined;
    const next = exists ? settings.modelSetups.map((setup) => (setup.id === id ? change(setup) : setup)) : [...settings.modelSetups, change({ id })];
    return next.filter((setup): setup is ModelSetup => setup !== undefined);
};

/** A setup's models, edited: written whole. Editing a worked-out preset makes it a written one from then on. */
export const withSetupPins = (settings: SetupSettings, id: string, pins: readonly ModelPin[]): SetupsWrite => ({
    modelSetups: replaced(settings, id, (setup) => ({ ...setup, pins: [...pins] })),
});

/** A setup renamed. A preset given back an empty name takes its own again; one of the owner's keeps the name it had. */
export const withSetupName = (settings: SetupSettings, id: string, name: string): SetupsWrite | undefined => {
    const trimmed = name.trim().slice(0, 40);
    if (trimmed === `` && !isPresetSetup(id)) {
        return undefined;
    }
    return {
        modelSetups: replaced(settings, id, ({ name: _name, ...setup }): ModelSetup | undefined => {
            if (trimmed !== ``) {
                return { ...setup, name: trimmed };
            }
            // A preset with neither a name nor models of its own is the preset as shipped: no entry at all.
            return isPresetSetup(id) && setup.pins === undefined ? undefined : setup;
        }),
    };
};

/** One way a list of models would change: what a press that replaces it says it will do before it is pressed. */
export type PinChange =
    | { readonly kind: `first`; readonly before: ModelPin; readonly after: ModelPin }
    | { readonly kind: `drop`; readonly pin: ModelPin }
    | { readonly kind: `add`; readonly pin: ModelPin }
    | { readonly kind: `order`; readonly pins: readonly ModelPin[] }
    | { readonly kind: `settings`; readonly before: ModelPin; readonly after: ModelPin };

// The account an entry names is one of its settings here: the same model moved onto another account is a change to say. So
// is following its line: the same model today, and another one after the next release.
const sameKnobs = (a: ModelPin, b: ModelPin): boolean =>
    (a.latest === true) === (b.latest === true) && a.effort === b.effort && a.thinking === b.thinking && a.fast === b.fast && a.harness === b.harness && pinnedAccount(a) === pinnedAccount(b);

/**
 * Everything replacing `now` with `next` changes, most consequential first: which model a job runs on first, the
 * models it loses and gains, a new order among the ones it keeps (only where the new first does not already explain
 * it), and a kept model's settings. A model is its provider and id; how it is run is its settings. Empty when the two
 * lists are the same.
 */
export const pinChanges = (now: readonly ModelPin[], next: readonly ModelPin[]): PinChange[] => {
    const nowKeys = new Set(now.map(modelPinKey));
    const nextKeys = new Set(next.map(modelPinKey));
    const [firstNow] = now;
    const [firstNext] = next;
    const first: PinChange[] =
        firstNow !== undefined && firstNext !== undefined && modelPinKey(firstNow) !== modelPinKey(firstNext)
            ? [{ kind: `first`, before: firstNow, after: firstNext }]
            : [];
    // The kept models in each list's order. A kept model promoted to first is already said, so it leads `now` here too
    // and only an order the first row does not explain is said again.
    const keptNow = now.map(modelPinKey).filter((key) => nextKeys.has(key));
    const keptNext = next.map(modelPinKey).filter((key) => nowKeys.has(key));
    const promoted = first.length > 0 && firstNext !== undefined && nowKeys.has(modelPinKey(firstNext)) ? modelPinKey(firstNext) : undefined;
    const expected = promoted === undefined ? keptNow : [promoted, ...keptNow.filter((key) => key !== promoted)];
    const order: PinChange[] = expected.some((key, at) => keptNext[at] !== key) ? [{ kind: `order`, pins: next }] : [];
    return [
        ...first,
        ...now.filter((pin) => !nextKeys.has(modelPinKey(pin))).map((pin): PinChange => ({ kind: `drop`, pin })),
        ...next.filter((pin) => !nowKeys.has(modelPinKey(pin))).map((pin): PinChange => ({ kind: `add`, pin })),
        ...order,
        ...next.flatMap((after): PinChange[] => {
            const before = now.find((pin) => modelPinKey(pin) === modelPinKey(after));
            return before === undefined || sameKnobs(before, after) ? [] : [{ kind: `settings`, before, after }];
        }),
    ];
};

/** A preset back on what is connected: its written models dropped, its name kept. */
export const withSuggestedModels = (settings: SetupSettings, id: PresetSetup): SetupsWrite => ({
    modelSetups: replaced(settings, id, ({ pins: _pins, ...setup }) => (setup.name === undefined ? undefined : setup)),
});

/** A new setup of the owner's, named by the caller (who knows the words), holding a copy of the models given. */
export const withNewSetup = (settings: SetupSettings, name: (n: number) => string, pins: readonly ModelPin[]): NewSetup => {
    const { id, n } = freeSetupId(settings);
    return { id, write: { modelSetups: [...settings.modelSetups, { id, name: name(n), pins: [...pins] }] } };
};

/** A job put on another setup, or (undefined) taken off every setup, back to running on nothing. */
export const withJobOn = (settings: SetupSettings, known: readonly PlacedJob[], role: ModelRole, target: string | undefined): SetupsWrite => ({
    roleSetups: withJobsPlaced(settings, known, [role], () => target),
});

/** Each of these jobs put on the preset suggested for it: the one press that sets a fresh sandbox going. */
export const withSuggestedPlaces = (settings: SetupSettings, known: readonly PlacedJob[], roles: readonly PlacedJob[]): SetupsWrite => ({
    roleSetups: withJobsPlaced(
        settings,
        known,
        roles.map((role) => role.id),
        (id) => roles.find((role) => role.id === id)?.setup,
    ),
});

/** A job given a setup of its own, starting as a copy of what it runs on now so nothing changes until it is edited. */
export const withJobOnNewSetup = (
    settings: SetupSettings,
    known: readonly PlacedJob[],
    role: ModelRole,
    name: (n: number) => string,
    pins: readonly ModelPin[],
): SetupsWrite => {
    const { id, write } = withNewSetup(settings, name, pins);
    return { ...write, roleSetups: withJobsPlaced(settings, known, [role], () => id) };
};

/**
 * A setup of the owner's deleted: its jobs are on none again, and listed as such, rather than moved where nobody chose.
 * A sandbox that never placed its jobs has none on a setup of the owner's, so its map stays unwritten.
 */
export const withoutSetup = (settings: SetupSettings, id: string): SetupsWrite => {
    const modelSetups = settings.modelSetups.filter((setup) => setup.id !== id);
    if (settings.roleSetups === undefined) {
        return { modelSetups };
    }
    return { modelSetups, roleSetups: Object.fromEntries(Object.entries(placedJobs(settings, [])).filter(([, target]) => target !== id)) };
};
