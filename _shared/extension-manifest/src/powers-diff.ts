import { DAEMON_ROUTE_SENTENCES, type ExtensionManifest, ExtensionManifestSchema, ROUTE_POWER_SENTENCES } from "./manifest.js";
import { fillTemplate, walkMeaning } from "./meaning.js";

// What an update asks for, mechanically. Each manifest folds to a set of POWERS, the consequential facts an owner
// approved, under a stable key (compared) with a plain sentence (shown). The diff is set arithmetic over the keys.
// Deliberately excludes plain settings, display marks, category and version; a power's internals moving keeps its key,
// since the sha pin answers that question instead.

export interface PowersDiff {
    // Powers the new manifest declares that the installed one didn't; the reason an update re-asks.
    readonly added: string[];
    readonly removed: string[];
    readonly unchanged: string[];
}

// The fold itself: every power a manifest declares, its stable key to the sentence shown for it. Read off the schema:
// each field that grants a power says so in its `.meta({ power })` (meaning.ts), so a field added to the manifest is
// either declared a power where it is defined or is not one.
export const powersOf = (manifest: ExtensionManifest): Map<string, string> => {
    const powers = new Map<string, string>();
    walkMeaning(ExtensionManifestSchema, manifest, (meaning, context) => {
        if (meaning.power !== undefined) {
            const key = fillTemplate(meaning.power.key, context);
            powers.set(key, meaning.power.sentences?.[key] ?? fillTemplate(meaning.power.sentence, context));
        }
    });
    return powers;
};

// A sentence kept with an approval, in today's words where the schema has since given its key a sentence of its own: an
// approval pinned before 2026-12-14 keeps "its backend calls the daemon route POST /agent" for the agent-runs power.
const RESAID = new Map<string, string>(Object.entries(DAEMON_ROUTE_SENTENCES));
export const powerSentenceNow = (key: string, kept: string): string => RESAID.get(key) ?? kept;

// The arithmetic over two folds, for a caller that kept a fold (key to sentence) rather than the manifest it came from.
export const diffPowerMaps = (from: ReadonlyMap<string, string>, to: ReadonlyMap<string, string>): PowersDiff => {
    const added: string[] = [];
    const removed: string[] = [];
    const unchanged: string[] = [];
    for (const [key, label] of to) {
        (from.has(key) ? unchanged : added).push(label);
    }
    for (const [key, label] of from) {
        if (!to.has(key)) {
            removed.push(label);
        }
    }
    return { added, removed, unchanged };
};

// `before` absent covers a first install: everything the manifest declares is `added`, the same vocabulary the install
// dialog already renders.
export const diffPowers = (before: ExtensionManifest | undefined, after: ExtensionManifest): PowersDiff =>
    diffPowerMaps(before === undefined ? new Map<string, string>() : powersOf(before), powersOf(after));

// A route power read back out of its sentence, so a screen can draw the route ("GET", "/ci/runs") rather than the prose
// around it. Undefined for every other power, the agent-runs one included: its sentence says what it spends instead.
export interface PowerRoute {
    readonly half: keyof typeof ROUTE_POWER_SENTENCES;
    /** `GET`, `POST`…, or empty for an entry declared without one. */
    readonly method: string;
    readonly path: string;
}

export const routeOfPower = (sentence: string): PowerRoute | undefined => {
    for (const half of ["sandbox", "daemon"] as const) {
        const template = ROUTE_POWER_SENTENCES[half];
        const lead = template.slice(0, template.indexOf("${value}"));
        if (sentence.startsWith(lead)) {
            const entry = sentence.slice(lead.length);
            const space = entry.indexOf(" ");
            return { half, method: space === -1 ? "" : entry.slice(0, space), path: space === -1 ? entry : entry.slice(space + 1) };
        }
    }
    return undefined;
};
