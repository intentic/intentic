import type { CapabilityCatalogEntry } from "@intentic/capability-catalog";
import { type CapabilityField, fieldApplies } from "@intentic/extension-manifest";
import { LOCAL_MODEL_WINDOW_MAX, LOCAL_MODEL_WINDOW_MIN } from "@intentic/sandbox-contract/schemas/capabilities";
import { type ForticlientConnection, isForticlientCiphertext } from "@intentic/sandbox-contract/schemas/vpn";
import { VAULTED } from "@intentic/sandbox-contract/policy/capability-secrets";
import { t } from "@intentic/ui/i18n";
import { submittedValue } from "./normalize";
import { formatCount } from "@intentic/ui/format";

// A tile declares fields; this module decides which are shown, what an answer means, and what
// reaches the daemon, as plain functions over the form's values. The only difference between add and
// edit: on edit, a blank secret box for a `stored` key means keep it, not unanswered.

const NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/;
// The daemon's entry id limit (sandbox-contract `entryId`); a longer paste is cut, not refused.
const NAME_MAX = 60;
// End-anchored and whitespace-free: uncheckpointed, a two-line paste passed and `fieldVerified` then put a green tick on
// it, which is worse than no tick. Parsed as well as matched, so the check stands behind what it vouches for.
const URL_RE = /^https?:\/\/\S+$/i;
const parsesAsUrl = (value: string): boolean => {
    if (!URL_RE.test(value)) {
        return false;
    }
    try {
        return new URL(value).hostname.length > 0;
    } catch {
        return false;
    }
};

// Repairs a typed name into a valid one instead of refusing it (case kept); only a name with nothing
// salvageable left is refused. Accents are folded to their base letter rather than dropped: deleting the
// é from `Café` leaves `Caf`, a different word, where folding leaves `Cafe`. An e-mail address becomes
// `ann-example-com`, and anything past the id limit is cut.
export const cleanName = (raw: string): string =>
    raw
        .trim()
        .normalize(`NFKD`)
        .replace(/\p{M}+/gu, ``)
        .replace(/[^a-zA-Z0-9_-]+/gu, `-`)
        .replace(/[-_]{2,}/g, `-`)
        .replace(/^[-_]+/, ``)
        .slice(0, NAME_MAX)
        .replace(/[-_]+$/, ``);

/** The form's values, keyed by field; every value, including a switch, is a string ("on"/"off"). */
export type FormValues = Record<string, string>;

// The credential keys the connection being edited already holds; empty when adding.
export type StoredSecrets = ReadonlySet<string>;
// Default for every rule below: nothing stored, i.e. an add.
const NOTHING_STORED: StoredSecrets = new Set<string>();

/** A blank box that means "keep what's there": this field holds a credential the browser was never shown. */
export const keepsSecret = (field: CapabilityField, value: string | undefined, stored: StoredSecrets): boolean =>
    field.secret === true && (value ?? ``).trim().length === 0 && stored.has(field.key);

// undefined means valid, here and in every rule below; the only unanswerable name is one with
// nothing left after cleanName repairs it. A name that is present but unusable says so as itself:
// "required" would be false in front of a box the user can see text in.
export const nameError = (name: string): string | undefined => {
    if (cleanName(name).length > 0) {
        return undefined;
    }
    return name.trim().length === 0 ? t(`capabilities.form.nameRequired`) : t(`capabilities.form.nameNoLatin`);
};

// Each rule refuses a value that is actually present; emptiness is handled separately by
// fieldMissing. The first rule to object is what the field shows.
type FieldRule = (field: CapabilityField, value: string) => string | undefined;

const RULES: readonly FieldRule[] = [
    (field, value) =>
        !field.secret && field.key.toLowerCase().includes(`url`) && !parsesAsUrl(value) ? t(`capabilities.form.invalidUrl`) : undefined,
    // Ciphertext lifted straight from a FortiClient config; the daemon rejects it, so refuse it before
    // the round trip.
    (_field, value) =>
        isForticlientCiphertext(value)
            ? t(`capabilities.form.forticlientCiphertext`)
            : undefined,
    (field, value) => {
        if (field.key !== `port`) {
            return undefined;
        }
        const port = Number(value);
        return Number.isInteger(port) && port >= 1 && port <= 65_535 ? undefined : t(`capabilities.form.invalidPort`);
    },
    // Context token bounds are imported from the schema, not restated, so box and schema cannot disagree.
    (field, value) => {
        if (field.key !== `contextTokens`) {
            return undefined;
        }
        const tokens = Number(value);
        return Number.isInteger(tokens) && tokens >= LOCAL_MODEL_WINDOW_MIN && tokens <= LOCAL_MODEL_WINDOW_MAX
            ? undefined
            : t(`capabilities.form.invalidTokens`, { min: formatCount(LOCAL_MODEL_WINDOW_MIN), max: formatCount(LOCAL_MODEL_WINDOW_MAX) });
    },
];

// fieldMissing: an untouched required field, shown as a quiet "required" only after a submit attempt.
// fieldInvalid: a present but malformed value, flagged on blur immediately.
export const fieldMissing = (field: CapabilityField, value: string | undefined, stored: StoredSecrets = NOTHING_STORED): boolean =>
    !keepsSecret(field, value, stored) && field.optional !== true && (value ?? ``).trim().length === 0;

export const fieldInvalid = (field: CapabilityField, value: string | undefined, stored: StoredSecrets = NOTHING_STORED): string | undefined => {
    // Left alone on an edit, there is nothing to refuse about a value the user is keeping.
    if (keepsSecret(field, value, stored)) {
        return undefined;
    }
    const trimmed = (value ?? ``).trim();
    if (trimmed.length === 0) {
        return undefined;
    }
    for (const rule of RULES) {
        const message = rule(field, trimmed);
        if (message !== undefined) {
            return message;
        }
    }
    return undefined;
};

// The two folded back together, for the callers that only ask "is this field fine".
export const fieldError = (field: CapabilityField, value: string | undefined, stored: StoredSecrets = NOTHING_STORED): string | undefined =>
    fieldMissing(field, value, stored) ? t(`capabilities.form.fieldRequired`) : fieldInvalid(field, value, stored);

/** Whether a box has been left (blurred) and whether a submit was refused: what decides how loudly it may object. */
export interface FieldVisit {
    readonly touched: boolean;
    readonly attempted: boolean;
}

// Refusals split by severity: `alarm` is red (a malformed value, or after a refused submit, a required empty box);
// `quiet` is the muted "Required" for a box merely tabbed past. Silent until the box is left or a submit refused.
export const fieldRefusal = (
    field: CapabilityField,
    value: string | undefined,
    stored: StoredSecrets,
    visit: FieldVisit,
): { readonly alarm: string | undefined; readonly quiet: boolean } => {
    if (!visit.touched && !visit.attempted) {
        return { alarm: undefined, quiet: false };
    }
    const missing = fieldMissing(field, value, stored);
    return {
        alarm: fieldInvalid(field, value, stored) ?? (visit.attempted && missing ? t(`capabilities.form.fieldRequired`) : undefined),
        quiet: !visit.attempted && missing,
    };
};

// An empty credential box's placeholder: the tile's own on add, or "already set, blank keeps it" over a stored one.
export const placeholderFor = (field: CapabilityField, value: string | undefined, stored: StoredSecrets): string | undefined =>
    keepsSecret(field, value, stored) ? t(`capabilities.form.keepStored`) : field.placeholder;

// What the sandbox tells of an endpoint's extra headers, whose values it never sends: that it has some, and their names.
const toldHeaders = (field: CapabilityField, values: FormValues): string | undefined =>
    field.key === `headers` && values[`hasHeaders`] === `on` ? (values[`headerNames`] ?? ``) : undefined;

/** Takes an endpoint's stored headers away with the next save: `buildConfig` sends them empty. */
export const forgetHeaders = (values: FormValues): void => {
    values[`hasHeaders`] = `off`;
};

/** What a field holds that its box does not show, and whether a press can take it away. */
export interface HeldBeside {
    readonly text: string;
    readonly forget: boolean;
}

const hostOf = (value: string | undefined): string | undefined => URL.parse(value ?? ``)?.host || undefined;

/**
 * An endpoint's headers by name while its box is left to keep them; and an address that was sent without the key in it
 * (`live` is the connection as sent), while it still names the server the sandbox keeps that key for.
 */
export const heldBeside = (
    field: CapabilityField,
    values: FormValues,
    stored: StoredSecrets,
    live: Record<string, string | number | boolean | undefined> | undefined,
): HeldBeside | undefined => {
    const names = keepsSecret(field, values[field.key], stored) ? toldHeaders(field, values) : undefined;
    if (names !== undefined) {
        return { text: names === `` ? `` : t(`capabilities.form.headersSet`, { names }), forget: true };
    }
    const host = field.secret !== true && stored.has(field.key) ? hostOf(values[field.key]) : undefined;
    return host === undefined || host !== hostOf(String(live?.[field.key] ?? ``))
        ? undefined
        : { text: t(`capabilities.form.addressKeyKept`), forget: false };
};

// The green check, shown only for fields with a rule that can genuinely vouch for the value (sha,
// URL, port); free text earns none.
export const fieldVerified = (field: CapabilityField, value: string | undefined): boolean => {
    const trimmed = (value ?? ``).trim();
    if (trimmed.length === 0 || field.secret === true || field.options !== undefined || field.boolean === true) {
        return false;
    }
    if (field.key === `ref`) {
        return isCommitSha(trimmed);
    }
    if (field.key === `port` || field.key === `contextTokens` || field.key.toLowerCase().includes(`url`)) {
        return fieldInvalid(field, trimmed) === undefined;
    }
    return false;
};

// Fields shown as inputs: const-valued fields are baked in, not rendered; when-gated ones only while
// `fieldApplies` (the daemon's own install-time check) holds. A field a key request keeps its request in is drawn inside
// that one (CertificateRequestField), not as a box of its own.
export const shownFields = (entry: CapabilityCatalogEntry, values: FormValues): readonly CapabilityField[] => {
    const applying = entry.fields.filter((field) => field.value === undefined && fieldApplies(field, values));
    const drawnInside = new Set(applying.flatMap((field) => (field.keyRequest?.request === undefined ? [] : [field.keyRequest.request])));
    return applying.filter((field) => !drawnInside.has(field.key));
};

// A field's answer before anyone gives one: its declared default, and a switch's "off" rather than empty, so it's
// always answered.
const defaultAnswer = (field: CapabilityField): string => field.default ?? (field.boolean === true ? `off` : ``);

// Advanced fields default correctly for nearly everyone and fold behind one line. A browser tile's fold is a specific
// offer (stored sign-in credentials), not generic "Advanced".
export const advancedLabel = (entry: CapabilityCatalogEntry): string =>
    entry.kind === `browser` ? t(`capabilities.form.browserAdvanced`) : t(`capabilities.form.advanced`);

// Whether the fold opens on arrival: only when it holds a value other than its default, so an edit never hides what
// it's set to.
export const foldHoldsChoice = (entry: CapabilityCatalogEntry, values: FormValues): boolean =>
    entry.fields.some(
        (field) => field.advanced === true && ((values[field.key] ?? ``) !== defaultAnswer(field) || toldHeaders(field, values) !== undefined),
    );

// Whether what refuses a submit sits in the fold, which then has to open: a refusal the reader cannot see is a form
// that looks broken.
export const refusedInFold = (entry: CapabilityCatalogEntry, values: FormValues, stored: StoredSecrets): boolean =>
    shownFields(entry, values).some(
        (field) =>
            field.advanced === true &&
            (fieldMissing(field, values[field.key], stored) || fieldInvalid(field, values[field.key], stored) !== undefined),
    );

// Judged by total label width, not option count: short labels fit inline, longer ones wrap or stack.
const INLINE_OPTIONS_BUDGET = 24;

export const inlineField = (field: CapabilityField): boolean => {
    if (field.boolean === true) {
        return true;
    }
    // A picker of other connections and a list of rows stack under their label, however short their words.
    if (field.options === undefined || field.multiline === true || field.connection !== undefined || field.keyValue === true) {
        return false;
    }
    return field.options.reduce((total, option) => total + option.label.length, 0) <= INLINE_OPTIONS_BUDGET;
};

// True when every visible field is answered (a stored credential counts) and cleanName(name) is a
// valid name.
export const formComplete = (entry: CapabilityCatalogEntry, values: FormValues, name: string, stored: StoredSecrets = NOTHING_STORED): boolean =>
    NAME_RE.test(cleanName(name)) &&
    shownFields(entry, values).every(
        (field) => field.optional === true || keepsSecret(field, values[field.key], stored) || (values[field.key] ?? ``).trim().length > 0,
    );

// The only `ref` an extension install may pin; a branch name would let code move after approval was
// given.
const SHA_RE = /^[0-9a-f]{40}$/u;

export const isCommitSha = (value: string | undefined): boolean => SHA_RE.test(value ?? ``);

// What the form is about to do: make a connection, store what changed on one, or set a connection that is not working up
// again as it stands.
export type SubmitAct = `new` | `changed` | `again`;

// Installed into the sandbox rather than reached from it, so its press adds something.
const INSTALLED_KINDS: ReadonlySet<CapabilityCatalogEntry[`kind`] | undefined> = new Set([`extension`, `plugin`, `localmodel`]);

/** Submit's word: a pre-filled form never offers to connect a live connection, nor to save changes nobody made. */
export const submitWord = (kind: CapabilityCatalogEntry[`kind`] | undefined, act: SubmitAct): string => {
    if (act === `new`) {
        return INSTALLED_KINDS.has(kind) ? t(`ui.action.add`) : t(`ui.action.connect`);
    }
    return act === `again` ? t(`ui.action.tryAgain`) : t(`capabilities.form.saveChanges`);
};

/** The press while it runs, as the receipt says it to a reader who left the page. */
export const submittingWords = (kind: CapabilityCatalogEntry[`kind`], editing: boolean, name: string): string => {
    if (editing) {
        return t(`capabilities.capabilitySubmit.saving`, { name });
    }
    return INSTALLED_KINDS.has(kind) ? t(`capabilities.capabilitySubmit.adding`, { name }) : t(`capabilities.capabilitySubmit.connecting`, { name });
};

/** The same press over a service that just said no: it saves without asking again. */
export const submitAnywayWord = (editing: boolean): string => (editing ? t(`capabilities.words.saveAnyway`) : t(`capabilities.words.connectAnyway`));

// Booleans arrive from the daemon's echo as booleans and from the form as "on"/"off".
const echoedAnswer = (value: string | number | boolean | undefined): string => {
    if (typeof value !== `boolean`) {
        return String(value);
    }
    return value ? `on` : `off`;
};

// Seed order: tile defaults, then live config (never a credential), then workspace prefill; dev
// autofill layers on in ./devSecrets.
export const seedValues = (
    entry: CapabilityCatalogEntry,
    live: Record<string, string | number | boolean | undefined> | undefined,
    prefill: Record<string, string>,
): FormValues => {
    const values: FormValues = {};
    for (const field of entry.fields) {
        if (field.value === undefined) {
            values[field.key] = defaultAnswer(field);
        }
    }
    for (const [key, value] of Object.entries(live ?? {})) {
        values[key] = echoedAnswer(value);
    }
    // Never seeds a secret; a prefill for a field the tile doesn't declare, or one the tile fixes, is
    // dropped.
    const kept: FormValues = Object.fromEntries(Object.entries(live ?? {}).map(([key, value]) => [key, echoedAnswer(value)]));
    for (const [key, value] of Object.entries(prefill)) {
        if (entry.fields.some((field) => field.key === key && field.secret !== true && field.value === undefined)) {
            values[key] = value;
            kept[key] = value;
        }
    }
    answerNewChoices(entry, values, kept);
    return values;
};

// How many of the answers a connection already holds the form would send differently (or not at all) as it stands.
const changedAnswers = (entry: CapabilityCatalogEntry, values: FormValues, kept: FormValues): number => {
    const sent = fieldConfig(entry, (field) => (fieldApplies(field, values) ? values[field.key] : undefined), values);
    return Object.entries(kept).filter(
        ([key, answer]) => entry.fields.some((field) => field.key === key && field.secret !== true) && sent[key] !== answer,
    ).length;
};

// A choice added to a card after a connection was saved (PostHog's region in front of what used to be one URL box) has
// no stored answer, and its default could hide or replace one the connection does hold: an edit would then quietly move
// the connection. Such a choice is answered with whichever of its options keeps what is held, or left unanswered.
const answerNewChoices = (entry: CapabilityCatalogEntry, values: FormValues, kept: FormValues): void => {
    for (const field of entry.fields) {
        if (field.value !== undefined || field.default === undefined || Object.hasOwn(kept, field.key)) {
            continue;
        }
        const changed = changedAnswers(entry, values, kept);
        if (changed === 0) {
            return;
        }
        const answers = [...(field.options ?? []).map((option) => option.value), ``];
        const best = answers
            .map((answer) => ({ answer, changed: changedAnswers(entry, { ...values, [field.key]: answer }, kept) }))
            .reduce((winner, candidate) => (candidate.changed < winner.changed ? candidate : winner), { answer: values[field.key] ?? ``, changed });
        values[field.key] = best.answer;
    }
};

// The fields a user types a credential into: never echoed back by the daemon, never filled in on their behalf.
export const secretFields = (entry: CapabilityCatalogEntry): readonly CapabilityField[] =>
    entry.fields.filter((field) => field.secret === true && field.value === undefined);

// Blanks every secret first: FortiClient's stored credentials are encrypted with a machine-bound key
// and cannot be exported, and any value left in those fields would belong to a different connection.
export const forticlientAnswers = (fields: readonly CapabilityField[], connection: ForticlientConnection): FormValues => {
    const answers: FormValues = {};
    for (const field of fields) {
        if (field.secret === true) {
            answers[field.key] = ``;
        }
    }
    answers[`provider`] = connection.provider;
    answers[`server`] = connection.server;
    answers[`port`] = String(connection.port);
    answers[`username`] = connection.username ?? ``;
    if (connection.provider !== `ipsec`) {
        return answers;
    }
    answers[`localId`] = connection.localId ?? ``;
    answers[`aggressive`] = connection.aggressive === true ? `on` : `off`;
    answers[`ikeVersion`] = `1`;
    // PFS controls whether quick mode can succeed; carried across from the export.
    answers[`pfs`] = connection.pfs === false ? `off` : `on`;
    if (connection.dhGroup !== undefined) {
        answers[`dhGroup`] = connection.dhGroup;
    }
    return answers;
};

// Fixed and gated-out fields are baked in or skipped as fieldApplies decides; an empty answer sends
// no key. Sets no `tier` or `registry`: those are the registry's facts, not something typed here.
export const buildConfig = (entry: CapabilityCatalogEntry, values: FormValues, stored: StoredSecrets = NOTHING_STORED): Record<string, string> =>
    fieldConfig(entry, (field) => {
        if (!fieldApplies(field, values)) {
            return undefined;
        }
        // Sends the marker, not a hole: an omitted key means "no longer has one", erasing or failing the
        // credential.
        if (keepsSecret(field, values[field.key], stored)) {
            return VAULTED;
        }
        const value = submittedValue(field, values[field.key]);
        // Said as empty, since the sandbox keeps headers an edit does not mention.
        if (value.length === 0 && field.key === `headers` && values[`hasHeaders`] === `off`) {
            return ``;
        }
        return value.length > 0 ? value : undefined;
    }, values);

// Config as capabilityEffects sees it: fixed fields baked in, the rest read from whatever source the
// caller passes (form values, tile defaults, or an instance's echoed config).
// `answers`, when given, gates a fixed value under a `when` (one per arm of a choice: PostHog's US and EU hosts); without
// them every fixed value is baked in, as a tile's defaults read it.
export const fieldConfig = (
    entry: CapabilityCatalogEntry,
    source: (field: CapabilityField) => string | undefined,
    answers?: Readonly<FormValues>,
): Record<string, string> => {
    const config: Record<string, string> = {};
    for (const field of entry.fields) {
        const pinned = answers === undefined || fieldApplies(field, answers) ? field.value : undefined;
        const value = field.value === undefined ? source(field) : pinned;
        if (value !== undefined) {
            config[field.key] = value;
        }
    }
    return config;
};
