import type { AccountUsage, AllowanceGroup, LegacyAccountUsage, LegacyUsageWindow, UsageWindow, WindowGates } from "../../schemas/providers/allowances.js";
import { wordsOf } from "./scope.js";
import { namedPeriod } from "../verdict/window-period.js";
import { allowanceGroups, type GroupSpec, type MeterSpec } from "./build.js";
import { GOOGLE_GEMINI_GROUP, GOOGLE_THIRD_PARTY_GROUP, idWords, PLAN_GROUP } from "./ids.js";
import { windowById } from "./walk.js";

/* READINGS FROM BEFORE ALLOWANCE GROUPS (2026-12-17), placed as today's readers place them. Before then a reading was one
   flat list of pools keyed by each endpoint's own word, and how long a pool ran, which models it gated and which allowance
   it was had to be read off those words. They still have to be, once, here: for an account-usage.json written then, for
   an older daemon's answer on the wire, and for the pool a stored refusal, run-out or learned burn rate names. The ids
   this answers are the ones today's readers give the same window, so a reading carried across the upgrade is matched by
   the first one after it. */

// A flat pool as the converter takes it: a released reading always said its gates, but a key filed alone (a refusal's
// `pool`) comes with nothing but its name.
type FlatPool = Omit<LegacyUsageWindow, "gates"> & { readonly gates?: WindowGates | undefined };

const GEMINI_WORDS = new Set(["gemini"]);
const THIRD_PARTY_WORDS = new Set(["claude", "gpt", "3p", "third", "party", "anthropic", "openai"]);

// The per-model kinds Claude's flat answer used (`seven_day_opus`), and the scoped kinds its `limits` answer used
// (`model:Opus`, `surface:Cowork`): every one a weekly slice, though neither its key nor its name says so.
const CLAUDE_SLICE = /^seven_day_([a-z]+)$/u;
const WEEK_SECONDS = 7 * 86_400;

const googleGroup = (window: FlatPool): GroupSpec => {
    const words = new Set(wordsOf(`${window.kind} ${window.label ?? ""}`));
    if ([...GEMINI_WORDS].some((word) => words.has(word))) {
        return { id: GOOGLE_GEMINI_GROUP, label: "Gemini models", gates: { models: ["gemini"] } };
    }
    if ([...THIRD_PARTY_WORDS].some((word) => words.has(word))) {
        return { id: GOOGLE_THIRD_PARTY_GROUP, label: "Claude and GPT models", gates: { models: ["claude", "gpt"] } };
    }
    const name = window.label?.split("·")[0]?.trim() ?? window.kind.slice("google:".length);
    return { id: `google:${idWords(name)}`, label: name, gates: window.gates ?? "all" };
};

const PLAN: GroupSpec = { id: PLAN_GROUP, gates: "all" };

/** The group a flat pool was part of, and the id its window takes where the group and length cannot name it alone. */
interface Placement {
    readonly group: GroupSpec;
    readonly id?: string;
}

// A group named by the pool's own key and name, where nothing else names it.
const ownGroup = (id: string, label: string | undefined, gates: WindowGates): GroupSpec => (label === undefined ? { id, gates } : { id, label, gates });

const placed = (window: FlatPool): Placement => {
    const { kind, label } = window;
    const gates: WindowGates = window.gates ?? "all";
    const [prefix = kind, rest = ""] = kind.split(/:(.*)/su);
    if (prefix === "refused" || prefix === "entitlement") {
        return { group: ownGroup(kind, label, gates), id: kind };
    }
    if (prefix === "google") {
        return { group: googleGroup(window) };
    }
    if (prefix === "surface") {
        return { group: { id: `surface:${idWords(rest)}`, label: rest, gates: "none" } };
    }
    if (prefix === "code-review") {
        return { group: { id: "code-review", label: "Code review", gates: "none" } };
    }
    if (prefix.startsWith("additional-")) {
        const name = label?.split("·")[0]?.trim() ?? prefix;
        return { group: { id: `additional:${idWords(name)}`, label: name, gates: "none" } };
    }
    if (gates === "none") {
        return { group: ownGroup(kind, label, "none"), id: kind };
    }
    if (prefix === "claude") {
        return { group: PLAN, id: `${PLAN_GROUP}:${idWords(rest)}` };
    }
    if (kind === "kimi:window") {
        return { group: PLAN, id: `${PLAN_GROUP}:throttle` };
    }
    return { group: PLAN };
};

// How long a flat pool ran: what its reader stated, else what its words name, else a Claude slice's week.
const legacyPeriod = (window: FlatPool): number | undefined =>
    window.periodSeconds ??
    namedPeriod(window)?.seconds ??
    (window.kind.startsWith("model:") || window.kind.startsWith("surface:") || CLAUDE_SLICE.test(window.kind) ? WEEK_SECONDS : undefined);

// The models a flat pool gated, where its kind said and its reading did not; absent so a group (Google, surfaces) keeps its own scope.
const legacyGates = (window: FlatPool): WindowGates | undefined => {
    if (window.gates !== undefined) {
        return window.gates;
    }
    const slice = CLAUDE_SLICE.exec(window.kind)?.[1];
    if (slice !== undefined) {
        return { models: [slice] };
    }
    if (window.kind.startsWith("model:")) {
        return { models: [window.kind.slice("model:".length)] };
    }
    const [prefix = window.kind, rest = ""] = window.kind.split(/:(.*)/su);
    if ((prefix === "refused" || prefix === "entitlement") && rest !== "") {
        return rest === "all" ? "all" : { models: [rest] };
    }
    return undefined;
};

const legacyMeter = (window: FlatPool): MeterSpec => {
    const { kind: _kind, gates: _gates, periodSeconds: _period, ...reading } = window;
    const gates = legacyGates(window);
    const { group, id } = placed(gates === undefined ? window : { ...window, gates });
    const meter: MeterSpec & { id?: string; periodSeconds?: number; gates?: WindowGates } = { ...reading, group };
    if (gates !== undefined) {
        meter.gates = gates;
    }
    const periodSeconds = legacyPeriod(window);
    if (id !== undefined) {
        meter.id = id;
    }
    if (periodSeconds !== undefined) {
        meter.periodSeconds = periodSeconds;
    }
    return meter;
};

/** A flat pre-group reading placed in groups, as today's readers would have placed it. */
export const legacyUsage = (usage: Omit<LegacyAccountUsage, "windows"> & { readonly windows: readonly FlatPool[] }): AccountUsage => {
    const { windows, ...facts } = usage;
    return { ...facts, groups: allowanceGroups(windows.map(legacyMeter)) };
};

/**
 * The id today's readers give the window a pre-group pool key named (`five_hour` → `plan:5h`, `model:Opus` →
 * `plan:7d:opus`, `google:3p-weekly` → `3p:7d`), for a stored refusal, run-out or burn rate filed under the key. A key
 * that names no length it can read keeps its group's id: the window it meant cannot be told apart from its neighbours.
 */
export const legacyWindowId = (kind: string, label?: string): string => {
    const pool: { kind: string; utilization: number; label?: string } = { kind, utilization: 0 };
    if (label !== undefined) {
        pool.label = label;
    }
    const [group] = legacyUsage({ windows: [pool], measuredAt: 0 }).groups;
    return group?.windows[0]?.id ?? kind;
};

/** The groups a usage frame carries: an `allowance_usage` frame's own, or an `account_usage` frame's flat pools (a runner
 * or daemon released before allowance groups, a transcript written then) placed in groups. */
export const usageEventGroups = (event: { readonly groups?: readonly AllowanceGroup[] | undefined; readonly windows?: readonly LegacyUsageWindow[] | undefined }): AllowanceGroup[] =>
    event.groups !== undefined ? [...event.groups] : legacyUsage({ windows: [...(event.windows ?? [])], measuredAt: 0 }).groups;

/**
 * The window a stored key names: a window id, or a pool key filed before allowance groups (a refusal's `pool`, a run-out,
 * a learned rate, another sandbox's pool signal), read as the id today's readers give that pool. Nothing stored is
 * rewritten: such records outlive a week at most, and an older sandbox still files and signals keys this way.
 */
export const windowFor = (usage: Pick<AccountUsage, "groups"> | undefined, key: string): UsageWindow | undefined =>
    windowById(usage, key) ?? windowById(usage, legacyWindowId(key));
