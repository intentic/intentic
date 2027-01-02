// Orders a model catalog the same way for every provider, since only Anthropic's /v1/models returns one worth keeping.
// Every other provider hands back a set in registry order, so this file derives an order instead, from the two facts an
// id reliably carries: tier (the adjective) and release (the numbers).

// A version-ish segment: digits/dots, optionally prefixed by v or k (`5.1`, `k3`); anything else is a name.
const VERSION_SEGMENT = /^(?:v|k)?[\d.]+$/i;

// A date stamp, not a version component: 6+ digits; conflating the two misorders a dated build's compare.
const DATE_SEGMENT = /^\d{6,}$/;

const segmentsOf = (id: string): string[] => id.split(/[-_]/);

// A model's family: its id with every version-ish segment dropped, so claude-opus-5 and claude-opus-4-8 land together.
// Derived, never listed.
export const familyOf = (id: string): string => {
    const stem = segmentsOf(id)
        .filter((segment) => !VERSION_SEGMENT.test(segment))
        .join("-");
    // An all-numeric id, or an ACP row's empty one, has no stem: it stands as its own family.
    return stem === "" ? id : stem;
};

// The words a routed channel ends an id on to fix one model's capacity or thinking level in its name. `max` and
// `thinking` are left out: gpt-5.1-codex-max is a model of its own, and kimi-k2-thinking is one its vendor sells as such.
const LEVEL_WORDS: ReadonlySet<string> = new Set(["tiered", "minimal", "low", "medium", "high", "xhigh"]);

// The line an id is a release of, whatever level it is spelled at: gemini-4-neon-xhigh and gemini-4-neon are both
// `gemini-neon`. What "the latest Opus" is the latest of.
const lineStemOf = (id: string): string => {
    const words = familyOf(id).split("-");
    while (words.length > 1 && LEVEL_WORDS.has(words.at(-1) ?? "")) {
        words.pop();
    }
    return words.join("-");
};

// A line its vendor went on under another name, which no rule can read off the ids. Google's own replacement table
// (aistudio.google.com/docs/choosing-a-model, read 2026-12-21): Flash and Hydrogen became Helium, Argon became Carbon and
// Pro became Neon. Flash-Lite kept its name. A new rename is one row.
const RENAMED_LINES: Readonly<Record<string, string>> = {
    "gemini-flash": "gemini-helium",
    "gemini-hydrogen": "gemini-helium",
    "gemini-argon": "gemini-carbon",
    "gemini-pro": "gemini-neon",
};

// The release an unnumbered id of a renamed line stands at: Google numbered these up to 4 and ships Helium with no number
// at all, which would otherwise read as the oldest model on its rung.
const UNNUMBERED_RELEASE: readonly number[] = [4, 1];
const NEW_NAMES: ReadonlySet<string> = new Set(Object.values(RENAMED_LINES));

export interface ModelRelease {
    // Version components in id order; empty for an unversioned id, which then reads as the oldest of its tier.
    readonly version: readonly number[];
    // The id's date stamp, 0 for none: the tiebreak between two builds of the same version.
    readonly date: number;
}

// xAI numbers its releases as decimals: Grok 4.20 is 4.2, which came out before 4.3, not a twentieth minor after 4.7.
const GROK = /(?:^|\/)grok-/i;
const DECIMAL_MINOR = /^(\d+\.\d)0$/;

export const releaseOf = (id: string): ModelRelease => {
    const numeric = segmentsOf(id)
        .filter((segment) => VERSION_SEGMENT.test(segment))
        .map((segment) => segment.replace(/^[vk]/i, ""))
        .map((segment) => (GROK.test(id) ? segment.replace(DECIMAL_MINOR, "$1") : segment));
    const stamps = numeric.filter((segment) => DATE_SEGMENT.test(segment)).map(Number);
    const version = numeric
        .filter((segment) => !DATE_SEGMENT.test(segment))
        .flatMap((segment) => segment.split(".").map(Number))
        .filter((component) => Number.isFinite(component));
    return {
        version: version.length === 0 && NEW_NAMES.has(lineStemOf(id)) ? UNNUMBERED_RELEASE : version,
        date: Math.max(0, ...stamps),
    };
};

/**
 * The id `options` lists for the same release as `model`: the same id, else the same family and version under that
 * catalog's own spelling. How one model is found on another provider that serves it (an API key's sign-in, key-move.ts).
 */
export const sameRelease = (options: readonly string[], model: string): string | undefined => {
    if (options.includes(model)) {
        return model;
    }
    const version = releaseOf(model).version.join(".");
    return options.find((option) => familyOf(option) === familyOf(model) && releaseOf(option).version.join(".") === version);
};

// Newest first. A missing component reads as -1, so gpt-5 sorts under gpt-5.1; the date stamp breaks the rest.
const compareRelease = (left: ModelRelease, right: ModelRelease): number => {
    for (let index = 0; index < Math.max(left.version.length, right.version.length); index += 1) {
        const diff = (right.version[index] ?? -1) - (left.version[index] ?? -1);
        if (diff !== 0) {
            return diff;
        }
    }
    return right.date - left.date;
};

// An id with no tier word sits on the frontier rung, not under it: it is likelier a new flagship than a budget model.
const TIER_RANK: Readonly<Record<string, number>> = {
    // Frontier: the tier a vendor ships last and charges most for.
    opus: 0,
    fable: 0,
    pro: 0,
    max: 0,
    ultra: 0,
    heavy: 0,
    // Everyday: the workhorse a step below the frontier.
    sonnet: 1,
    flash: 1,
    // Google's names for the line Flash became.
    hydrogen: 1,
    helium: 1,
    mini: 1,
    // Meta's low-cost line, beside Spark and Wonder.
    ember: 1,
    // Efficient: the cheap/fast end, the rung that costs less than the one above it.
    haiku: 2,
    // An open-weights model re-served beside a vendor's line (gpt-oss on Google's) is this rung by construction.
    oss: 2,
    lite: 2,
    nano: 2,
    fast: 2,
    slow: 2,
    small: 2,
};

const UNRANKED = -1;

// A release-local ladder (Codex 5.6 sol>terra>luna), kept separate so cross-release recency still outranks it.
const RELEASE_TIER_RANK: Readonly<Record<string, number>> = {
    sol: 0,
    terra: 1,
    luna: 2,
};

const lastRankOf = (family: string, ranks: Readonly<Record<string, number>>): number => {
    let rank = UNRANKED;
    for (const segment of family.split("-")) {
        const found = ranks[segment];
        if (found !== undefined) {
            rank = found;
        }
    }
    return rank;
};

const releaseTierRankOf = (family: string): number => lastRankOf(family, RELEASE_TIER_RANK);

// How hard an id says it will think; only the quiet-rung rule below reads it, and `namesThinking` for a label.
const THINKING_RANK: Readonly<Record<string, number>> = {
    minimal: 0,
    none: 0,
    low: 1,
    medium: 3,
    high: 4,
    max: 4,
    // A switch, not a level: vending `kimi-k2` beside `kimi-k2-thinking` names the same model, reasoning turned on.
    thinking: 4,
};

// An id naming no level sits between both ends, the provider's default, not the cheapest or dearest reading.
const UNSTATED_THINKING = 2;

const thinkingRankOf = (family: string): number => {
    const rank = lastRankOf(family, THINKING_RANK);
    return rank === UNRANKED ? UNSTATED_THINKING : rank;
};

// The last recognized word wins: gemini-flash-lite is Flash's cheap end, gpt-codex-max is Codex's frontier end.
// Kimi is the exception for `flash`: K3.2 Flash is its flagship line ahead of K3.1 Pro, not a rung below it.
export const tierRankOf = (family: string): number => (family === "kimi-flash" ? 0 : lastRankOf(family, TIER_RANK));

// A row naming a level BELOW the provider's default is a quieter rung of its tier, not a model of its own, so it sorts
// under that tier's ordinary rows before any release is read. Read here and not just from the cheap end because a
// routed channel vends one row per level with inconsistent ids: `gemini-3.1-pro-low` carries version digits and
// `gemini-pro-agent` (the same model, loud) carries none, so on release alone the quiet row leads its tier and becomes
// the catalog default.
const quietRankOf = (family: string): number => (thinkingRankOf(family) < UNSTATED_THINKING ? 1 : 0);

// The rung the order reads: an id with no tier word shares the frontier's, so release decides between them. Ranking it
// above the frontier instead seated kimi-k3 and even kimi-k2-thinking over kimi-k3.1-pro, whose `pro` is Kimi's flagship.
const orderRankOf = (family: string): number => Math.max(0, tierRankOf(family));

// The canonical order of two ids: tier first, then the quiet rung, then release, then a release-local tier. Stable
// under Array#toSorted, so ids this rule cannot separate keep their arrival order.
export const compareModelIds = (left: string, right: string): number => {
    const leftFamily = familyOf(left);
    const rightFamily = familyOf(right);
    return (
        orderRankOf(leftFamily) - orderRankOf(rightFamily) ||
        quietRankOf(leftFamily) - quietRankOf(rightFamily) ||
        compareRelease(releaseOf(left), releaseOf(right)) ||
        releaseTierRankOf(leftFamily) - releaseTierRankOf(rightFamily)
    );
};

// The order for a catalog its endpoint published as an unordered set (everything but Anthropic). Ties break on id, not
// arrival order, since a registry can reorder a tied set between refreshes.
export const compareUnrankedModelIds = (left: string, right: string): number => compareModelIds(left, right) || left.localeCompare(right);

// The names a line has gone by from this one on, newest first: gemini-flash answers [gemini-helium, gemini-flash].
const namesOnwards = (stem: string): readonly string[] => {
    const names = [stem];
    for (let next = RENAMED_LINES[stem]; next !== undefined && !names.includes(next); next = RENAMED_LINES[next]) {
        names.unshift(next);
    }
    return names;
};

/**
 * The newest model `models` lists in the line `id` is a release of (claude-opus-5-5 → claude-opus-5-6), followed across a
 * vendor's renames; undefined when the list holds none of that line. `id` need not be listed, nor carry a version.
 *
 * A level spelled into an id is held to while the list has it: SWE-2 Flash Medium is on Devin's free plan and SWE-2 Flash
 * High is not, so the newest Flash of a Medium one is the newest Medium, or one naming no level.
 */
export const latestInLine = (models: readonly string[], id: string): string | undefined => {
    const spelling = familyOf(id);
    for (const stem of namesOnwards(lineStemOf(id))) {
        const line = models.filter((model) => lineStemOf(model) === stem);
        const alike = line.filter((model) => familyOf(model) === spelling || familyOf(model) === stem);
        const spelledAlike = (model: string): number => (familyOf(model) === spelling ? 0 : 1);
        const [newest] = (alike.length > 0 ? alike : line).toSorted(
            (left, right) => compareRelease(releaseOf(left), releaseOf(right)) || spelledAlike(left) - spelledAlike(right) || compareUnrankedModelIds(left, right),
        );
        if (newest !== undefined) {
            return newest;
        }
    }
    return undefined;
};

// A reasoning switch spelled into an id (claude-opus-4-6-thinking) is the same model turned on, not a line of its own here.
const THINKING_SWITCH = /-thinking$/;

/**
 * The newer release of `id`'s own line that `served` lists (claude-opus-5-5-high → claude-opus-5-6), or undefined where
 * `id` is as new as any. `served` may span providers: Google sells Claude a release or two behind Anthropic. An id that
 * carries no version is its vendor's name for the current one, so nothing is newer; nor is another build of the same one.
 */
export const newerRelease = (served: readonly string[], id: string): string | undefined => {
    const { version } = releaseOf(id);
    const newest = version.length === 0 ? undefined : latestInLine(served, id.replace(THINKING_SWITCH, ""));
    return newest !== undefined && compareRelease({ version: releaseOf(newest).version, date: 0 }, { version, date: 0 }) < 0 ? newest : undefined;
};

// True only for an id that spells out a level above the quiet end, so an unannotated id is never accused of it.
// Exported so a settings row can label a pinned thinking variant.
export const namesThinking = (id: string): boolean => thinkingRankOf(familyOf(id)) > UNSTATED_THINKING;

/* MAKERS WHOSE BEST MODEL IS NOT A FRONTIER ONE (2026-12-21), by the word their ids open with: each of their models
   stands one rung below where its name puts it. Their flagships carry no tier word, so they read as the frontier, and
   Grok was suggested for High beside Opus. On the Artificial Analysis Intelligence Index that day, each at its most effort:

     High      Opus 5.6 65, GPT-6.3 Astra 61, Gemini 4 Neon 59
     Medium    Sonnet 5.6 59, Gemini Helium 55, GPT-6.1 Terra 47
     Low       Haiku 5.5 34, GPT-6 Luna 24
     Meta      Muse Wonder Full 46, Wonder 40, Ember 1.1 37
     Z.ai      GLM-5.4 37, GLM-5.3-Flash 26
     xAI       Grok 4.7 34

   A maker that catches up with the High row comes off this list. */
const MAKERS_A_RUNG_DOWN: ReadonlySet<string> = new Set(["grok", "muse", "glm"]);
const CHEAPEST_RUNG = 2;

// Which of three rungs an id stands on: 0 the frontier, 1 the everyday workhorse, 2 the cheap end. A tier word decides
// where there is one, a release-local ladder (sol, terra, luna) where there is not, and an id with neither is read as
// the frontier, the rung the catalog order already files it on; then its maker's place above. What the preset setups are
// worked out from.
export const modelRungOf = (id: string): number => {
    const family = familyOf(bareId(id));
    const tier = tierRankOf(family);
    const named = Math.max(0, tier === UNRANKED ? releaseTierRankOf(family) : tier);
    return MAKERS_A_RUNG_DOWN.has(family.split("-")[0] ?? family) ? Math.min(named + 1, CHEAPEST_RUNG) : named;
};

/* THE FRONTIER, RECORDED (2026-12-07).

   What a turn is told can depend on how strong its model is: the lean guidance (the sandbox's agent/prompt/guidance.ts)
   goes only to a vendor's top model. FreeHand (arXiv 2612.02442) found a frontier model does better under a prompt that
   only describes its setup, while a weaker one does better under a product's rules (Sonnet 5.5: 41.6% under Claude Code's
   presets against 34.9% under FreeHand's own). Nothing recorded which models are which. A catalog row holds only what its
   provider reports (schemas/providers/provider-oauth.ts ModelSchema), and modelRungOf above reads a rung off the tier word in
   an id, putting an id it cannot read (kimi-k3) on the top rung. That suits a picker leading with a new
   flagship. It does not suit deciding which model works without rules.

   So the frontier is this table: one row per model line, keyed by its family (familyOf: the id without its version
   segments) and the first release that counts. A line not listed is not the frontier until a row says so, so adding a
   vendor's new top line means adding one row. */

export interface FrontierLine {
    // familyOf's answer for the line's ids, after the variant words below: `claude-opus` for claude-opus-5-5,
    // claude-opus-4-8 and a routed claude-opus-5-5-high.
    readonly family: string;
    // Whose line it is, for whoever reads the table.
    readonly vendor: string;
    // The first release on the frontier, in releaseOf's components. An id with no version at all (a vendor's alias for its
    // current one: gemini-pro-agent) counts.
    readonly since: readonly number[];
    // The first release that no longer counts, where a stronger line overtook this one within the vendor.
    readonly before?: readonly number[];
}

export const FRONTIER_LINES: readonly FrontierLine[] = [
    { family: "claude-opus", vendor: "Anthropic", since: [4] },
    { family: "claude-fable", vendor: "Anthropic", since: [5] },
    // OpenAI's base line (gpt-5.5, gpt-6), the top of a release's own ladder (gpt-5.6-sol), its Codex line (gpt-5-codex,
    // gpt-5.1-codex-max) and Pro. Terra, luna, mini and oss are the rungs below.
    { family: "gpt", vendor: "OpenAI", since: [5] },
    // Sol led the 5.x lines; from 6, Astra sits above it, and the paper measured GPT-6 Sol on the weaker side of the
    // crossover (Codex's presets 34.9% against FreeHand's 29.2% on Terminal-Bench 4) and GPT-6-astra on the stronger.
    { family: "gpt-sol", vendor: "OpenAI", since: [5], before: [6] },
    { family: "gpt-astra", vendor: "OpenAI", since: [6] },
    { family: "gpt-codex", vendor: "OpenAI", since: [5] },
    { family: "gpt-pro", vendor: "OpenAI", since: [5] },
    { family: "gemini-pro", vendor: "Google", since: [3] },
    { family: "gemini-ultra", vendor: "Google", since: [3] },
    // Grok 4 and its point releases (grok-4.20-0309-reasoning); grok-3, the fast and mini lines are not.
    { family: "grok", vendor: "xAI", since: [4] },
    { family: "grok-heavy", vendor: "xAI", since: [4] },
];

// The words a routed channel appends to one model's id for a thinking level, a reasoning switch or a release state.
// They name the same model, so they are read past: claude-opus-5-5-high is Opus 5.5 and gemini-3.1-pro-low is Gemini 3.1
// Pro. `max` is one of them, which files gpt-5.1-codex-max with the Codex line it tops.
const VARIANT_WORDS: ReadonlySet<string> = new Set([
    "minimal",
    "none",
    "low",
    "medium",
    "high",
    "xhigh",
    "max",
    "thinking",
    "reasoning",
    "non",
    "preview",
    "latest",
    "agent",
]);

/** A model id without the CLI's context-window suffix (`claude-opus-5-5[1m]` to `claude-opus-5-5`), the form a message names. */
export const apiModel = (id: string): string => id.replace(/\[[^\]]*\]$/u, "");

// The id as a catalog spells it: a routed `provider/` prefix and that suffix are not the model's.
const bareId = (id: string): string => apiModel(id.split("/").at(-1) ?? id);

const lineOf = (id: string): string =>
    familyOf(id)
        .split("-")
        .filter((word) => !VARIANT_WORDS.has(word))
        .join("-");

// Whether a release is at or past a line's first: components compared in order, a missing one reading as 0.
const atOrPast = (version: readonly number[], since: readonly number[]): boolean => {
    for (let index = 0; index < Math.max(version.length, since.length); index += 1) {
        const diff = (version[index] ?? 0) - (since[index] ?? 0);
        if (diff !== 0) {
            return diff > 0;
        }
    }
    return true;
};

/** The table's row for a model id, or undefined where the id is not on the frontier (and for no id at all). */
export const frontierLineOf = (id: string | undefined): FrontierLine | undefined => {
    if (id === undefined || id.trim() === "") {
        return undefined;
    }
    const bare = bareId(id.trim().toLowerCase());
    const row = FRONTIER_LINES.find((line) => line.family === lineOf(bare));
    if (row === undefined) {
        return undefined;
    }
    const { version } = releaseOf(bare);
    if (version.length === 0) {
        return row;
    }
    const overtaken = row.before !== undefined && atOrPast(version, row.before);
    return atOrPast(version, row.since) && !overtaken ? row : undefined;
};

/** Whether a model id is its vendor's frontier, by the table above. A turn that names no model is not. */
export const isFrontierModel = (id: string | undefined): boolean => frontierLineOf(id) !== undefined;
