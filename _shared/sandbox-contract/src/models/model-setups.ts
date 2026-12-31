import { z } from "zod";
import { type ModelPin, ModelPinSchema } from "../schemas/agent.js";
import { isEndpointProvider } from "./agent-catalog.js";
import { compareModelIds, latestInLine, modelRungOf } from "./model-order.js";
import { followLatest, type ModelSource, nearestEffort } from "./model-pins.js";
import { type NativeProvider, providerSpec } from "./provider-specs.js";
import { coreModelRole, type ModelRole, type ModelRoleEntry, type ModelRoleSpec, PRESET_SETUPS, type PresetSetup, ROLES_BEFORE_CONTRIBUTIONS } from "./model-roles.js";

// A setup is a named, ordered list of models that any number of jobs run on: edited once, used by every job put there.
// Every sandbox has three, Low, Medium and High, worked out from the accounts it has connected until the owner edits
// one; the owner adds any others. Until a job is placed, every job runs on its suggested preset (model-roles.ts `setup`,
// or its extension's declaration). Saved assignments stay as written: a job left out runs on nothing. Every reader
// resolves a job through here, daemon and browser alike, so the settings page shows what will run.

export const MODEL_SETUP_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;

export const ModelSetupSchema = z.object({
    id: z.string().regex(MODEL_SETUP_ID).describe("Which setup this is. `low`, `medium` and `high` are the three every sandbox has; any other is one you made."),
    name: z.string().trim().min(1).max(40).optional().describe("What it is called on the settings page. Left out, a preset keeps its own name."),
    pins: z
        .array(ModelPinSchema)
        .max(10)
        .optional()
        .describe(
            "The models it runs on, tried in order, so one spent account does not take its jobs down. Left out on a preset, it is worked out from the accounts this sandbox has connected and follows them as they change; left out on one you made, it has none.",
        ),
});
export type ModelSetup = z.infer<typeof ModelSetupSchema>;

export const isPresetSetup = (id: string): id is PresetSetup => PRESET_SETUPS.some((preset) => preset === id);

// The settings a job's models are read from; a slice, so a caller holding only these two can resolve. `roleSetups` absent
// is a sandbox that never placed its jobs: each runs on its suggested preset. (2026-11-26) Until then the schema wrote
// the suggestions down at the first save of any setting, so an extension installed later found its jobs on none.
export interface SetupSettings {
    readonly modelSetups: readonly ModelSetup[];
    readonly roleSetups?: Readonly<Partial<Record<ModelRole, string>>> | undefined;
}

// What a job is suggested, which resolution reads when the sandbox never placed its jobs: the sandbox's own job's from its
// table by id; an extension's from its declaration, which a caller holding the job list passes (`suggested`). An id
// nobody declares is suggested nothing, so such a sandbox runs it on none.
const coreSuggestion = (role: ModelRole): PresetSetup | undefined => coreModelRole(role)?.setup;

/** The preset suggested for one of the sandbox's own jobs when it is placed; an extension's says its own (`setup`). */
export const suggestedSetup = (role: ModelRole): PresetSetup => coreSuggestion(role) ?? `medium`;

// First entry wins: a hand-edited file holding one id twice means the earlier, as everywhere else a list is read.
export const storedSetup = (settings: Pick<SetupSettings, "modelSetups">, id: string): ModelSetup | undefined =>
    settings.modelSetups.find((setup) => setup.id === id);

/**
 * The setup a job runs on, or undefined while it is on none (left out of a saved map, placed on a setup that is gone, or
 * never placed and suggested nothing).
 */
export const roleSetupId = (settings: SetupSettings, role: ModelRole, suggested: PresetSetup | undefined = coreSuggestion(role)): string | undefined => {
    const assigned = settings.roleSetups === undefined ? suggested : settings.roleSetups[role];
    return assigned !== undefined && (isPresetSetup(assigned) || storedSetup(settings, assigned) !== undefined) ? assigned : undefined;
};

/**
 * The served jobs, each with the setup it runs on now (`on`), left out while it is on none. Read by the job's own
 * suggestion, as a run resolves it, so a sandbox that never placed its jobs answers every one on its preset.
 */
export const withPlacements = (settings: SetupSettings, roles: readonly ModelRoleEntry[]): ModelRoleEntry[] =>
    roles.map((role) => {
        const on = roleSetupId(settings, role.id, role.setup);
        return on === undefined ? role : { ...role, on };
    });

// What a setup runs on before anything is connected or resolved: a written list, or a preset still to be worked out.
// A snapshot of this is what a turn carries, so it is judged by one setup however its accounts change mid-turn.
export type SetupLadder = { readonly kind: `pins`; readonly pins: readonly ModelPin[] } | { readonly kind: `preset`; readonly preset: PresetSetup };

const NO_MODELS: SetupLadder = { kind: `pins`, pins: [] };

export const setupLadder = (settings: Pick<SetupSettings, "modelSetups">, id: string | undefined): SetupLadder => {
    if (id === undefined) {
        return NO_MODELS;
    }
    const pins = storedSetup(settings, id)?.pins;
    if (pins !== undefined) {
        return { kind: `pins`, pins };
    }
    return isPresetSetup(id) ? { kind: `preset`, preset: id } : NO_MODELS;
};

export const roleLadder = (settings: SetupSettings, role: ModelRole, suggested: PresetSetup | undefined = coreSuggestion(role)): SetupLadder =>
    setupLadder(settings, roleSetupId(settings, role, suggested));

/** True only for a ladder that can never name a model, whatever is connected: a written list left empty. */
export const ladderIsEmpty = (ladder: SetupLadder): boolean => ladder.kind === `pins` && ladder.pins.length === 0;

const PRESET_RUNG = { high: 0, medium: 1, low: 2 } as const satisfies Record<PresetSetup, number>;
const RUNG_PRESET = ["high", "medium", "low"] as const satisfies readonly PresetSetup[];

// One place on a preset: a provider, and what it is suggested to run there.
interface PresetSeat {
    readonly provider: NativeProvider;
    // One exact release, taken before the line while the provider lists it. Not followed: its successors are another offer.
    readonly exact?: string;
    // Any id of the line it sits on, read by latestInLine, so no release has to be written here. Absent, or not in the
    // provider's list: its newest model on the preset's rung.
    readonly line?: string;
    // Held to what the model offers, so `max` is the most it has, and left to its own default where it publishes no tiers.
    readonly effort?: string;
}

/* WHAT EACH PRESET SUGGESTS, IN THE ORDER IT IS TRIED (2026-12-21).

   Until then a preset took connected providers in the provider table's order, Claude first, so titles, commit subjects
   and everyday sessions spent the subscription the hard work needed while a free sign-in sat unused. Low and Medium now
   spend what costs nothing first (ProviderAccess `free`: Devin and Google), then the subscriptions, cheapest line first.

   Read off the owner's sandbox, which had run this way for a fortnight: of 907 helper calls 41 failed, and nearly all went
   to Devin's free SWE-1.6 Slow. Since 2026-12-28 Devin's seat on Low is SWE-2 Flash Medium too, the owner's pick: as
   free, and in his use the better one on Low as well. Google is second on Low and first on Medium
   because its whole Gemini family draws on one weekly allowance: titles spent on Flash-Lite are Helium turns gone. On Medium
   the free models run at the most effort they have, since it costs nothing. Kimi is
   last on both, having mostly missed the 20s deadline of the helper jobs that reached it; High keeps it behind Claude and
   Codex, since 12 of its 33 turns there stopped on a spent allowance, 8 of them half way through.

   Meta and Z.ai have no seat on High (the scores are at model-order.ts MAKERS_A_RUNG_DOWN) and close Medium behind
   Kimi, in the order they score. Meta's Ember leads the subscriptions on Low: it scores over Haiku and Luna, answers
   soonest and costs least of them, $0.09 a task on that index against $2.28 and $0.27. Since 2026-12-31 Grok is the
   owner's pick on both cheap lanes, and stays off High: X-High on Medium, right after SWE-2 Flash, and Low, right
   before Luna. 4.7 is xAI's one current line. */
const PRESET_SEATS: Readonly<Record<PresetSetup, readonly PresetSeat[]>> = {
    low: [
        { provider: "devin", line: "swe-flash-medium" },
        { provider: "gemini", line: "gemini-flash-lite", effort: "minimal" },
        { provider: "meta", line: "muse-ember", effort: "low" },
        // The owner's pick, ahead of Luna.
        { provider: "grok", line: "grok", effort: "low" },
        { provider: "codex", line: "gpt-luna", effort: "low" },
        { provider: "claude", line: "claude-haiku", effort: "low" },
        // The owner's pick over K3, which needs a paid plan and is what the plain line would follow to.
        { provider: "kimi", exact: "kimi-k2.6", line: "kimi", effort: "low" },
        { provider: "zai", line: "glm-flash", effort: "low" },
    ],
    medium: [
        { provider: "gemini", line: "gemini-helium", effort: "max" },
        // The level is in the id: Medium is the most Devin's free plan includes, and High and Max need a paid one.
        { provider: "devin", line: "swe-flash-medium", effort: "max" },
        // Named, since xAI also lists Grok 4.20 Multi-Agent and Grok Build, lines of their own. X-High is the most it offers.
        { provider: "grok", line: "grok", effort: "xhigh" },
        { provider: "codex", line: "gpt-terra", effort: "high" },
        { provider: "claude", line: "claude-sonnet", effort: "high" },
        // Its strongest model thinking little, rather than plain K3 thinking hard.
        { provider: "kimi", line: "kimi-pro", effort: "low" },
        { provider: "meta", line: "muse-wonder", effort: "high" },
        { provider: "zai", line: "glm", effort: "high" },
    ],
    high: [
        // Named, since Fable shares its rung and costs more.
        { provider: "claude", line: "claude-opus", effort: "medium" },
        { provider: "codex", line: "gpt-astra", effort: "medium" },
        { provider: "kimi", line: "kimi-pro", effort: "high" },
        { provider: "gemini", line: "gemini-neon", effort: "high" },
    ],
};

// Enough for every seat down to Kimi's on Medium, Grok's included: with the free ones first, a list cut shorter would
// drop the subscriptions behind them.
const PRESET_LENGTH = 6;

// The rungs a preset turns to when nothing connected has a model on its own, nearest first. Low never
// climbs to the frontier: a title is not worth an Opus call, and its jobs do without a model where there is none.
const NEXT_RUNGS = { high: [1, 2], medium: [0, 2], low: [1] } as const satisfies Record<PresetSetup, readonly (0 | 1 | 2)[]>;

// A model its provider names as the slow one, which it gives away for that.
const SLOW = /(?:^|[-_])slow(?:$|[-_])/i;

// The first segment most of a catalog's ids share (`gemini`, `gpt`, `claude`): the provider's own family, as opposed to
// a model it also serves from someone else, which Google's catalog does with Claude's.
const ownPrefix = (models: readonly string[]): string | undefined => {
    const counts = new Map<string, number>();
    for (const model of models) {
        const prefix = model.split(/[-_]/)[0] ?? model;
        counts.set(prefix, (counts.get(prefix) ?? 0) + 1);
    }
    return [...counts].toSorted(([, a], [, b]) => b - a)[0]?.[0];
};

// A provider's pick for a rung: its own newest there, or a borrowed one only when it has none of its own.
const newestOnRung = (models: readonly string[], rung: number): string | undefined => {
    const own = ownPrefix(models);
    const onRung = models.filter((model) => modelRungOf(model) === rung).toSorted(compareModelIds);
    return onRung.find((model) => model.split(/[-_]/)[0] === own) ?? onRung[0];
};

// What one provider is suggested on a preset: its seat's line, else its newest model on the rung. A slow model is never
// suggested, on Low either: a Devin account with nothing else once had its small slow one suggested as High.
const suggestedModel = (preset: PresetSetup, seat: PresetSeat | undefined, models: readonly string[]): string | undefined => {
    const quick = models.filter((model) => !SLOW.test(model));
    return (
        (seat?.exact === undefined ? undefined : models.find((model) => model === seat.exact)) ??
        (seat?.line === undefined ? undefined : latestInLine(models, seat.line)) ??
        newestOnRung(quick, PRESET_RUNG[preset])
    );
};

const suggestedPin = (source: ModelSource, model: string, seat?: PresetSeat): ModelPin => {
    const offered = source.efforts?.[model] ?? [];
    const effort = seat?.effort;
    return { provider: source.provider, model, ...(model === seat?.exact ? {} : { latest: true }), ...(effort === undefined || offered.length === 0 ? {} : { effort: nearestEffort(effort, offered) }) };
};

const isFree = (pin: ModelPin): boolean => providerSpec(pin.provider)?.access.kind === "free";

/**
 * A preset's models, from what is connected: each connected provider's place on it (PRESET_SEATS), then any other
 * connected provider's newest model on the preset's rung, in the order the sources come in. Every entry but one named
 * exactly is on the latest of its line, so a preset the owner starts editing goes on following releases. `models` must hold only models that can
 * run a turn, since a preset feeds whole sessions as well as one-shot jobs. Local endpoints are left out: what someone
 * installed for themselves is theirs to put on a setup, not a suggestion.
 */
export const presetPins = (preset: PresetSetup, sources: readonly ModelSource[]): readonly ModelPin[] => {
    const connected = sources.filter((source) => source.ready && !isEndpointProvider(source.provider));
    const seats = PRESET_SEATS[preset];
    const placeOf = (source: ModelSource): number => {
        const at = seats.findIndex((seat) => seat.provider === source.provider);
        return at === -1 ? seats.length : at;
    };
    const pins = connected
        .toSorted((left, right) => placeOf(left) - placeOf(right))
        .flatMap((source) => {
            const seat = seats[placeOf(source)];
            const model = suggestedModel(preset, seat, source.models);
            return model === undefined ? [] : [suggestedPin(source, model, seat)];
        });
    // A sandbox with free sign-ins alone has little on the frontier and a thin allowance for it, so its hard work steps
    // down to its everyday models rather than stopping.
    const stepped = preset === "high" && pins.every(isFree) ? [...pins, ...presetPins("medium", sources)] : pins;
    if (stepped.length > 0) {
        return stepped.filter((pin, at) => stepped.findIndex((other) => other.provider === pin.provider && other.model === pin.model) === at).slice(0, PRESET_LENGTH);
    }
    // Everything connected sits on another rung (Z.ai's one line, say): suggested from there, not from nowhere.
    for (const rung of NEXT_RUNGS[preset]) {
        const near = connected.flatMap((source) => {
            const quick = source.models.filter((id) => !SLOW.test(id));
            // The line it is seated on there, while that line does stand on the rung (Kimi's Medium one is a frontier model).
            const line = PRESET_SEATS[RUNG_PRESET[rung]].find((seat) => seat.provider === source.provider)?.line;
            const seated = line === undefined ? undefined : latestInLine(quick, line);
            const model = seated !== undefined && modelRungOf(seated) === rung ? seated : newestOnRung(quick, rung);
            return model === undefined ? [] : [suggestedPin(source, model)];
        });
        if (near.length > 0) {
            return near.slice(0, PRESET_LENGTH);
        }
    }
    return [];
};

/** What a ladder runs on now: a written list, or a preset worked out from `sources`, each entry on one exact model. */
export const ladderPins = (ladder: SetupLadder, sources: readonly ModelSource[]): readonly ModelPin[] =>
    followLatest(ladder.kind === `pins` ? ladder.pins : presetPins(ladder.preset, sources), sources);

/** The models a job runs on, in try order, before readiness filters them (model-pins.ts `readyChain`). */
export const rolePins = (
    settings: SetupSettings,
    role: ModelRole,
    sources: readonly ModelSource[],
    suggested: PresetSetup | undefined = coreSuggestion(role),
): readonly ModelPin[] => ladderPins(roleLadder(settings, role, suggested), sources);

// A job as a placement reads it: its id and the preset it is suggested.
export type PlacedJob = Pick<ModelRoleSpec, "id" | "setup">;

/**
 * The map a placement starts from: as stored, or, in a sandbox that never placed its jobs, every job it knows on its
 * suggestion, written down now so placing one job leaves the rest where they ran. `known` is every job, switched-off
 * extensions' included, so their choices are not lost.
 */
export const placedJobs = (settings: Pick<SetupSettings, "roleSetups">, known: readonly PlacedJob[]): Record<ModelRole, string> =>
    settings.roleSetups === undefined
        ? Object.fromEntries(known.map((job) => [job.id, job.setup]))
        : Object.fromEntries(Object.entries(settings.roleSetups).flatMap(([role, id]) => (id === undefined ? [] : [[role, id]])));

/** The map with these jobs moved: each onto the setup `target` names, or (undefined) off every setup. */
export const withJobsPlaced = (
    settings: Pick<SetupSettings, "roleSetups">,
    known: readonly PlacedJob[],
    roles: readonly ModelRole[],
    target: (role: ModelRole) => string | undefined,
): Record<ModelRole, string> => {
    const next = placedJobs(settings, known);
    for (const role of roles) {
        const id = target(role);
        if (id === undefined) {
            delete next[role];
        } else {
            next[role] = id;
        }
    }
    return next;
};

/** The placements without one job, or undefined when they never named it: whose it was (an automation, a role) is gone. */
export const withoutJob = (settings: Pick<SetupSettings, "roleSetups">, job: ModelRole): Record<ModelRole, string> | undefined => {
    if (settings.roleSetups?.[job] === undefined) {
        return undefined;
    }
    const { [job]: _gone, ...rest } = placedJobs(settings, []);
    return rest;
};

/**
 * The map after an extension arranged one of its own jobs (`POST /settings/model-roles/own`), or undefined where there is
 * nothing to write. `beside` named: `job` goes where that job's stored choice is, or off where it has none; in a sandbox
 * that never placed its jobs both already run on their suggestions, so nothing is written. None named: `job` comes off
 * every setup, every other job written down where it ran.
 */
export const withOwnJobPlaced = (
    settings: Pick<SetupSettings, "roleSetups">,
    known: readonly PlacedJob[],
    job: ModelRole,
    beside: ModelRole | undefined,
): Record<ModelRole, string> | undefined => {
    const stored = settings.roleSetups;
    if (stored === undefined) {
        return beside === undefined ? withJobsPlaced(settings, known, [job], () => undefined) : undefined;
    }
    const target = beside === undefined ? undefined : stored[beside];
    return stored[job] === target ? undefined : withJobsPlaced(settings, known, [job], () => target);
};

// Two lists are the same ladder when every entry names the same model run the same way, in the same order.
const pinsKey = (pins: readonly ModelPin[]): string =>
    JSON.stringify(pins.map((pin) => Object.fromEntries(Object.entries(pin).filter(([, value]) => value !== undefined).toSorted(([a], [b]) => a.localeCompare(b)))));

/** Whether two lists are the same ladder: the same models, run the same way, in the same order. */
export const samePins = (a: readonly ModelPin[], b: readonly ModelPin[]): boolean => pinsKey(a) === pinsKey(b);

// The lowest free `setup-N`, so ids stay short and a deleted one's number is reused: the Jobs page names its own the same way.
export interface FreeSetupId {
    readonly id: string;
    readonly n: number;
}
export const freeSetupId = (settings: Pick<SetupSettings, "modelSetups">): FreeSetupId => {
    for (let n = 1; ; n += 1) {
        if (storedSetup(settings, `setup-${n}`) === undefined) {
            return { id: `setup-${n}`, n };
        }
    }
};

// How many setups settings may hold (SandboxSettingsSchema `modelSetups`).
export const MODEL_SETUPS_MAX = 20;

/**
 * The setup a list of models written somewhere else moves onto (2026-12-20, an automation's own list): the stored setup
 * already holding exactly that list, or a new one named `name` holding it. Undefined when a new one is needed and the
 * settings hold as many as they may.
 */
export interface SetupForPins {
    readonly id: string;
    readonly modelSetups: readonly ModelSetup[];
}
export const setupForPins = (settings: Pick<SetupSettings, "modelSetups">, pins: readonly ModelPin[], name: string): SetupForPins | undefined => {
    const key = pinsKey(pins);
    const same = settings.modelSetups.find((setup) => setup.pins !== undefined && setup.pins.length > 0 && pinsKey(setup.pins) === key);
    if (same !== undefined) {
        return { id: same.id, modelSetups: settings.modelSetups };
    }
    if (settings.modelSetups.length >= MODEL_SETUPS_MAX) {
        return undefined;
    }
    const { id } = freeSetupId(settings);
    return { id, modelSetups: [...settings.modelSetups, { id, name: name.trim().slice(0, 40), pins: [...pins] }] };
};

// Setups made from per-job lists: every job that held a list is placed, so the map holds a setup for each it names.
export interface RoleListSetups {
    readonly modelSetups: ModelSetup[];
    readonly roleSetups: Record<ModelRole, string>;
}

/**
 * Setups for a set of per-job lists, the shape settings had before setups (2026-10-12): jobs holding the same list share
 * one setup, a list most of whose jobs are suggested one preset becomes that preset while it is free, and the rest are
 * new setups. A job with no list, or an empty one, ran on nothing and is left on none. Exported for the settings
 * history and for tests that want a job on exact models. `roles` is the jobs it reads, in order: by default every job the
 * table held until 2026-11-26, the conversion's own.
 */
export const setupsFromRoleLists = (
    lists: Partial<Record<ModelRole, readonly ModelPin[]>>,
    roles: readonly Pick<ModelRoleSpec, "id" | "setup">[] = ROLES_BEFORE_CONTRIBUTIONS,
): RoleListSetups => {
    const modelSetups: ModelSetup[] = [];
    const roleSetups: Record<ModelRole, string> = {};
    const groups = new Map<string, Pick<ModelRoleSpec, "id" | "setup">[]>();
    for (const role of roles) {
        const list = lists[role.id];
        if (list !== undefined && list.length > 0) {
            const key = JSON.stringify(list);
            groups.set(key, [...(groups.get(key) ?? []), role]);
        }
    }
    let made = 0;
    for (const group of groups.values()) {
        const pins = lists[group[0]!.id] ?? [];
        // The preset most of these jobs are suggested; a tie goes to the first job's, the table's own order.
        const votes = group.map((role) => role.setup);
        const preset = votes.toSorted((a, b) => votes.filter((vote) => vote === b).length - votes.filter((vote) => vote === a).length)[0]!;
        const free = storedSetup({ modelSetups }, preset) === undefined;
        const id = free ? preset : `setup-${++made}`;
        modelSetups.push(free ? { id, pins: [...pins] } : { id, name: `Setup ${made}`, pins: [...pins] });
        for (const role of group) {
            roleSetups[role.id] = id;
        }
    }
    return { modelSetups, roleSetups };
};
