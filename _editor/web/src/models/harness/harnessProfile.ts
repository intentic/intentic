import {
    type EndpointHarness,
    endpointHarnessText,
    explainHarnessProfile,
    HARNESS_PROFILE_SETTINGS,
    type HarnessProfile,
    type HarnessProfileSettings,
    LEAN_WINDOW_BELOW,
    parseEndpointHarness,
} from "@intentic/sandbox-contract/models/harness/harness-profile";
import { t } from "@intentic/ui/i18n";
import type { IconName } from "@intentic/ui/icons";
import type { GrantChip } from "../capabilities/grants";

/* "RUNS AS": WHICH HARNESS PROFILE A MODEL OR A ROLE RUNS ON, in the editor's words (the contract's
   models/harness/harness-profile.ts holds the table and the rule that picks a row). Auto stores nothing and leaves the
   pick to the sandbox, so every override here is one an owner made on purpose: on an endpoint card (for the endpoint, and
   for single models of it), on the local model card, and on a role's Runs on tab. Nothing here resolves a profile the
   daemon would not: what Auto means on a card is said only as far as the contract's own rule settles it from that card. */

/** A "Runs as" answer: one of the profiles, or `auto`, which stores nothing. */
export type HarnessChoice = HarnessProfile | `auto`;

export const HARNESS_CHOICES: readonly HarnessChoice[] = [`auto`, `strong`, `standard`, `lean`];

export const choiceOf = (profile: HarnessProfile | undefined): HarnessChoice => profile ?? `auto`;
export const profileOf = (choice: HarnessChoice): HarnessProfile | undefined => (choice === `auto` ? undefined : choice);

const NAMES = {
    auto: () => t(`sandbox.harnessProfile.choices.auto`),
    strong: () => t(`sandbox.harnessProfile.choices.strong`),
    standard: () => t(`sandbox.harnessProfile.choices.standard`),
    lean: () => t(`sandbox.harnessProfile.choices.lean`),
} as const satisfies Readonly<Record<HarnessChoice, () => string>>;

/** A choice by the name the editor gives it: Auto, Full, Standard, Lean. */
export const choiceName = (choice: HarnessChoice): string => NAMES[choice]();

// What each profile gives a turn, in one line: what it keeps, what it drops, and who it is for.
const WHAT = {
    strong: () => t(`sandbox.harnessProfile.what.strong`),
    standard: () => t(`sandbox.harnessProfile.what.standard`),
    lean: () => t(`sandbox.harnessProfile.what.lean`),
} as const satisfies Readonly<Record<HarnessProfile, () => string>>;

export const profileLine = (profile: HarnessProfile): string => WHAT[profile]();

/** The card the choice is made on, which decides what Auto means there. */
export type HarnessPlace = { readonly kind: `endpoint`; readonly baseUrl: string | undefined } | { readonly kind: `localmodel` };

// What Auto runs a card on, as far as the card alone settles it: a managed model and a server on the owner's own machine
// or network are lean whatever else holds; any other endpoint is standard until a model's window or a failed tool-call
// test makes it lean, which only the model's own row knows. Asked of the contract's rule, never worked out here.
const autoLine = (place: HarnessPlace): string => {
    const endpoint = place.kind === `localmodel` ? { baseUrl: ``, managed: true } : { baseUrl: place.baseUrl ?? `` };
    return explainHarnessProfile({ endpoint }).profile === `lean`
        ? t(`sandbox.harnessProfile.auto.local`)
        : t(`sandbox.harnessProfile.auto.endpoint`, { window: `${LEAN_WINDOW_BELOW / 1000}k` });
};

/** The one line under a "Runs as" choice: what the picked profile drops and why, or what Auto runs it on here. */
export const choiceLine = (choice: HarnessChoice, place: HarnessPlace): string => (choice === `auto` ? autoLine(place) : profileLine(choice));

/** The choices as a segmented control or a picker lists them, each with its line. */
export const choiceOptions = (place: HarnessPlace): readonly { readonly value: HarnessChoice; readonly label: string; readonly hint: string }[] =>
    HARNESS_CHOICES.map((value) => ({ value, label: choiceName(value), hint: choiceLine(value, place) }));

// WHAT A TURN IS GIVEN, piece by piece, read off the contract's table so a chip moves with it. The files and the shell are
// every profile's, so the leanest turn is seen to keep them.
const GIVEN = [
    { key: `core`, icon: `terminal`, word: () => t(`sandbox.harnessProfile.given.core`), of: () => true },
    { key: `tools`, icon: `wrench`, word: () => t(`sandbox.harnessProfile.given.tools`), of: (row, full) => row.tools === full.tools },
    { key: `subagents`, icon: `subagents`, word: () => t(`sandbox.harnessProfile.given.subagents`), of: (row) => row.orchestration },
    { key: `reach`, icon: `desktop`, word: () => t(`sandbox.harnessProfile.given.reach`), of: (row, full) => row.reach === full.reach },
    { key: `instructions`, icon: `book`, word: () => t(`sandbox.harnessProfile.given.instructions`), of: (row, full) => row.basePrompt === full.basePrompt },
    { key: `notes`, icon: `align-left`, word: () => t(`sandbox.harnessProfile.given.notes`), of: (row, full) => row.notes === full.notes },
] as const satisfies readonly {
    readonly key: string;
    readonly icon: IconName;
    readonly word: () => string;
    readonly of: (row: HarnessProfileSettings, full: HarnessProfileSettings) => boolean;
}[];

/** What a profile gives a turn and what it leaves out, a chip each in one order, so a pick lights or dims them in place. */
export const profileChips = (profile: HarnessProfile): readonly GrantChip[] =>
    GIVEN.map(({ key, icon, word, of }) => ({ key, icon, word: word(), on: of(HARNESS_PROFILE_SETTINGS[profile], HARNESS_PROFILE_SETTINGS.strong) }));

/** A card form's field that holds a "Runs as" answer: an endpoint's `harness` text, or a local model's `profile`. */
export type HarnessField = `endpointHarness` | `localModelProfile`;

export const harnessFieldOf = (kind: string, key: string): HarnessField | undefined => {
    if (kind === `endpoint` && key === `harness`) {
        return `endpointHarness`;
    }
    return kind === `localmodel` && key === `profile` ? `localModelProfile` : undefined;
};

// ENDPOINT CARDS hold their override as JSON text (contract EndpointHarnessTextSchema): the endpoint's own profile, and
// single models' by the exact id the endpoint's catalog names them with. Text an older or newer daemon stored that this
// build cannot read reads as no override, which an edit then replaces.

export const endpointHarnessOf = (text: string | undefined): EndpointHarness => parseEndpointHarness(text) ?? {};

/**
 * The card's text with one answer changed: the endpoint's own where `model` is absent, else that model's. `undefined`
 * clears it (Auto, or "as the endpoint" for a model); a text that names nothing is empty, so the field is not kept as `{}`.
 */
export const withEndpointProfile = (text: string | undefined, profile: HarnessProfile | undefined, model?: string): string => {
    const held = endpointHarnessOf(text);
    if (model === undefined) {
        return endpointHarnessText({ ...held, profile }) ?? ``;
    }
    const models = Object.fromEntries(Object.entries(held.models ?? {}).filter(([id]) => id !== model));
    return endpointHarnessText({ ...held, models: profile === undefined ? models : { ...models, [model]: profile } }) ?? ``;
};

// A TURN'S PROFILE, as the chat says it ran (the contextTrim notice's `profile`, contract schemas/context-trim.ts): what
// a profile gives a turn that a full turn has otherwise, a sentence each, read off the contract's table so the account
// moves with it.
type Piece = `orchestration` | `reach` | `tools` | `toolSearch`;
const PIECES = {
    orchestration: () => t(`chat.sandboxNotice.harness.pieces.orchestration`),
    reach: () => t(`chat.sandboxNotice.harness.pieces.reach`),
    tools: () => t(`chat.sandboxNotice.harness.pieces.tools`),
    toolSearch: () => t(`chat.sandboxNotice.harness.pieces.toolSearch`),
} as const satisfies Readonly<Record<Piece, () => string>>;

/** How a profile's turns differ from a full one's, in the order a reader misses them: subagents, accounts, tools, tool search. */
export const profileDifferences = (profile: HarnessProfile): readonly string[] => {
    const row = HARNESS_PROFILE_SETTINGS[profile];
    const full = HARNESS_PROFILE_SETTINGS.strong;
    const pieces: Piece[] = [
        ...(row.orchestration ? [] : [`orchestration` as const]),
        ...(row.reach === full.reach ? [] : [`reach` as const]),
        ...(row.tools === full.tools ? [] : [`tools` as const]),
        // Nothing waits behind a search where only the core tools are offered, so its absence is not worth a word there.
        ...(row.toolSearch === full.toolSearch || row.tools === `core` ? [] : [`toolSearch` as const]),
    ];
    return pieces.map((piece) => PIECES[piece]());
};
