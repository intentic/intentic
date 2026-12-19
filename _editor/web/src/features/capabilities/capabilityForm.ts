import { restoreSignIns, signInForm } from "../../models/capabilities/signIn/fieldSignIn";
import { type CapabilityCatalogEntry, capabilityFieldAvailable, instancesOf } from "@intentic/capability-catalog";
import { t } from "@intentic/ui/i18n";
import { entryName } from "../../models/capabilities/catalogCopy";
import type { CapabilityField } from "@intentic/extension-manifest";
import type { ForticlientConnection } from "@intentic/sandbox-contract/schemas/vpn";
import type { CapabilityProbe, CapabilityRecommendation, CapabilitySummary } from "@intentic/sandbox-contract/schemas/capabilities";
import type { NoticeModel } from "@intentic/ui";
import { computed, nextTick, reactive, type Ref, ref, watch } from "vue";
import { auditOffered, replacedPin } from "./model/audit";
import { rememberedSecrets } from "./model/devSecrets";
import { type ContributionOf, formEffects, type ManifestOf } from "./model/effects";
import {
    cleanName,
    fieldRefusal,
    fieldVerified,
    foldHoldsChoice,
    type FormValues,
    formComplete,
    forticlientAnswers,
    nameError,
    placeholderFor,
    refusedInFold,
    seedValues,
    shownFields,
    type StoredSecrets,
    submitAnywayWord,
    submitWord,
} from "../../models/capabilities/form";
import { cleanedPaste, containerUrlFix, expandPaste, normalizeFieldValue, summarisesWireguard, wireguardSummary } from "../../models/capabilities/normalize";
import { slotsOf } from "./kinds/kindSlots";
import { hostPresets, withNewDeviceGrants } from "./model/previews";
import { versionReadToken } from "./model/refs";
import { openingName, suggestName } from "../../models/capabilities/tiles";
import type { PairedLink } from "../../components/linkPairing";

// The configuration form over the open tile: its answers and name, which boxes were left and whether a submit was
// refused, what a paste unpacked, the Advanced fold, and what the answers add up to. Re-seeded whenever the URL opens
// another tile or connection.

// The answers as one comparable string: an emptied box reads as one never filled, and key order is not a change.
const answersKey = (values: Readonly<FormValues>): string =>
    JSON.stringify(
        Object.entries(values)
            .filter(([, value]) => value !== ``)
            .sort(([a], [b]) => a.localeCompare(b)),
    );

// A box's value once a paste lands at its caret, over any selection; at the end when the caret is unknown.
const splicedAtCaret = (current: string, event: ClipboardEvent, pasted: string): string => {
    const box = event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement ? event.target : undefined;
    const start = box?.selectionStart ?? current.length;
    const end = box?.selectionEnd ?? current.length;
    return `${current.slice(0, start)}${pasted}${current.slice(end)}`;
};

// Who already holds a name being added. Every tile's connections, not just the open one's: ids are one namespace and
// the daemon's add is an upsert, so a name checked against the open tile alone let a Windows PC be saved over a Linux PC
// of the same name, platform and all. `elsewhere` is that holder when it is another tile's, where the usual "open it
// above" would point at nothing. Nothing is held while editing: the name is the connection's own. Nor by the name this
// form's own add went out under (`pressed`): the daemon lists a connection once it is stored, before its add finishes
// streaming, so the list read mid-add holds the very connection being added.
export interface NameHolder {
    readonly taken: boolean;
    readonly elsewhere: CapabilitySummary | undefined;
}
const nameHolder = (
    name: string,
    editing: CapabilitySummary | undefined,
    capabilities: readonly CapabilitySummary[],
    instances: readonly CapabilitySummary[],
    pressed: string | undefined,
): NameHolder => {
    const holder = editing === undefined && name !== pressed ? capabilities.find((capability) => capability.id === name) : undefined;
    const ownTile = holder !== undefined && instances.some((instance) => instance.id === holder.id);
    return { taken: holder !== undefined, elsewhere: ownTile ? undefined : holder };
};

// What the name box says under a taken name: open it above when this tile holds it, or which tile does when another one
// is the holder, since there is nothing above to open.
export const takenNameWords = (name: string, held: NameHolder, tiles: readonly CapabilityCatalogEntry[]): string => {
    const holder = held.elsewhere;
    if (holder === undefined) {
        return `"${name}${t(`capabilities.capabilities.alreadyExistsOpenRow`)}`;
    }
    const tile = tiles.find((entry) => instancesOf(entry, [holder]).length > 0);
    return tile === undefined
        ? t(`capabilities.capabilities.nameTakenByAnother`, { name })
        : t(`capabilities.capabilities.nameTakenOnTile`, { name, tile: entryName(tile) });
};

export interface FormHost {
    readonly hosted?: Readonly<Ref<boolean>>;
    readonly selected: Readonly<Ref<CapabilityCatalogEntry | undefined>>;
    // The connection the form is over; undefined while adding.
    readonly editing: Readonly<Ref<CapabilitySummary | undefined>>;
    // Whether the new connection's row is open: opening it again starts from a clean form, not the one left behind.
    readonly adding?: Readonly<Ref<boolean>>;
    // The open tile's connections, the ones a taken name can be opened from above.
    readonly instances: Readonly<Ref<readonly CapabilitySummary[]>>;
    // Every tile's connections, which a new name must not collide with (nameHolder).
    readonly capabilities: Readonly<Ref<readonly CapabilitySummary[]>>;
    // The machine arriving to be connected, by name; `` otherwise.
    readonly device: Readonly<Ref<string>>;
    readonly recommendationFor: (tile: string) => CapabilityRecommendation | undefined;
    readonly contributionOf: ContributionOf;
    // The declaring extension's manifest, for what it does for a card beyond the card itself (its tools).
    readonly manifestOf?: ManifestOf;
    // The page's notice, which a fresh form clears.
    readonly error: Ref<NoticeModel | null>;
    // A new computer opens with Comfort's switches ticked (the guardrails' `capabilities.deviceDefaults` allows it).
    readonly newDeviceGrants?: Readonly<Ref<boolean>>;
    // The page's Simple | Advanced level: at Advanced the form opens with its advanced fields unfolded.
    readonly advanced?: Readonly<Ref<boolean>>;
}

// The page switched to Advanced unfolds the form's advanced fields; back to Simple leaves the fold as the reader set it.
const unfoldAtAdvanced = (advanced: Readonly<Ref<boolean>> | undefined, open: Ref<boolean>): void => {
    watch(
        () => advanced?.value === true,
        (now) => {
            if (now) {
                open.value = true;
            }
        },
    );
};

// The form's state a pairing in <LinkPairing> writes: the far sandbox already holds the link, so only Add is left.
interface LinkedFill {
    readonly name: Ref<string>;
    readonly nameEdited: Ref<boolean>;
    readonly keptSecrets: Ref<StoredSecrets>;
    readonly values: FormValues;
    readonly touched: Set<string>;
}

const linkedPicker =
    (form: LinkedFill) =>
    (paired: PairedLink): void => {
        form.name.value = paired.id;
        form.nameEdited.value = true;
        form.keptSecrets.value = new Set<string>();
        form.values[`url`] = paired.url;
        form.values[`token`] = paired.token;
        form.values[`name`] = paired.name;
        form.touched.clear();
    };

// Fills the form from a registry pick in <PluginRegistryBrowse>, name included.
const registryPicker =
    (form: Pick<LinkedFill, `name` | `nameEdited` | `values`>) =>
    (answers: { name: string; url: string; ref: string; path: string; token: string }): void => {
        form.name.value = answers.name;
        form.nameEdited.value = true;
        Object.assign(form.values, { url: answers.url, ref: answers.ref, path: answers.path, token: answers.token });
    };

// The submit's press, under the name it is about to write: that name stays put (a suggestion would otherwise move on to
// the next free one under the add) and stops counting as taken, since the list re-read mid-add lists it. A write that
// failed hands it back, so a name the daemon turned out to hold for another connection is said as taken again; unless
// the form has moved on to another press since, whose name is not this one's to hand back.
const presser = (pressedAs: Ref<string | undefined>, nameEdited: Ref<boolean>) => ({
    pressed: (id: string): void => {
        pressedAs.value = id;
        nameEdited.value = true;
    },
    unpressed: (id: string): void => {
        if (pressedAs.value === id) {
            pressedAs.value = undefined;
        }
    },
});

/**
 * Whether the open card is added by its own press (a linked sandbox's pairing, the fleet's Allow), so the form's by-hand
 * Add stays hidden: until the Advanced fold is opened or a pairing's answers are in the form, and never on an edit.
 */
export const addsByItself = (
    entry: CapabilityCatalogEntry | undefined,
    editing: CapabilitySummary | undefined,
    foldOpen: boolean,
    values: Readonly<FormValues>,
): boolean => slotsOf(entry?.kind).addsByItself === true && editing === undefined && !foldOpen && (values[`token`] ?? ``) === ``;

// A tile's fields on one side of the Advanced fold, less those this kind of machine cannot offer (a GPU on a hosted one).
const fieldsOf = (entry: CapabilityCatalogEntry, values: FormValues, on: { advanced: boolean; hosted: boolean }): readonly CapabilityField[] =>
    shownFields(entry, values).filter((field) => (field.advanced === true) === on.advanced && capabilityFieldAvailable(entry, field.key, on.hosted));

// A form's opening answers: the tile's defaults, the connection's own, a link's prefill. A new computer opens with
// Comfort's switches ticked while the guardrails say so (`newDevice`); never an open one, whose answers are its own.
const openingAnswers = (
    entry: CapabilityCatalogEntry,
    instance: CapabilitySummary | undefined,
    prefill: Record<string, string>,
    newDevice: boolean | undefined,
): FormValues => {
    const seeded = seedValues(entry, instance?.config, prefill);
    return entry.kind === `device` && instance === undefined && newDevice === true ? withNewDeviceGrants(seeded, prefill) : seeded;
};

export const useCapabilityForm = (host: FormHost) => {
    const { selected, editing, instances, capabilities, device, recommendationFor, contributionOf, manifestOf, error } = host;
    const name = ref(``);
    // Whether the user (or a picked tile) chose the name; until then the field tracks the live suggestion.
    const nameEdited = ref(false);
    // Repaired save name (spaces/punctuation to hyphens); every consumer of the name reads this, not the raw input.
    const savedName = computed(() => cleanName(name.value));
    const namePreview = computed(() => (savedName.value !== `` && savedName.value !== name.value.trim() ? savedName.value : undefined));
    // The name this form's add went out under (presser), until the form is seeded again: counted as a collision with
    // itself, every add said "already exists" under its own name from the moment the daemon stored it (2026-11-21).
    const pressedAs = ref<string>();
    // A typed name that matches an existing connection, on any tile, is refused rather than silently overwritten.
    const nameHeld = computed(() => nameHolder(savedName.value, editing.value, capabilities.value, instances.value, pressedAs.value));
    const nameCollision = computed(() => nameHeld.value.taken);
    const nameProblem = computed(() => nameError(name.value));
    const values = reactive<FormValues>({});
    // Credentials this form is keeping; cleared when the form's subject changes (e.g. a FortiClient import).
    const keptSecrets = ref<StoredSecrets>(new Set<string>());
    // Field keys the user has blurred; errors show only after a field has been visited.
    const touched = reactive(new Set<string>());
    // True once a submit has been refused; only then does an empty required field turn red.
    const attempted = ref(false);
    const shaking = ref(false);
    // One-line account of what a paste unpacked into, keyed by the field that took it.
    const pasteNotes = reactive<Record<string, string>>({});
    const advancedOpen = ref(false);
    // What the last Test said, which goes with the form it was asked of.
    const probeResult = ref<CapabilityProbe>();
    // Whose credential the last probe named; the suggestion keeps it until the form clears, so a refetch lands on `<tile>-<who>`.
    const probedWho = ref<string>();

    // A name nobody chose follows the live suggestion, clear of every tile's names (nameHolder); editing keeps its own.
    const resuggest = (entry: CapabilityCatalogEntry): void => {
        if (!nameEdited.value && editing.value === undefined) {
            name.value = suggestName(entry, capabilities.value, probedWho.value);
        }
    };
    watch(capabilities, () => {
        if (selected.value !== undefined) {
            resuggest(selected.value);
        }
    });

    const clear = (): void => {
        name.value = ``;
        nameEdited.value = false;
        pressedAs.value = undefined;
        for (const bag of [values, pasteNotes]) {
            for (const key of Object.keys(bag)) {
                delete bag[key];
            }
        }
        probeResult.value = undefined;
        probedWho.value = undefined;
        keptSecrets.value = new Set<string>();
        error.value = null;
        touched.clear();
        attempted.value = false;
        shaking.value = false;
    };

    // The answers as they were seeded, which an open row's Save is offered against: nothing changed, nothing to save.
    const seeded = ref(``);
    const seed = (): void => {
        const entry = selected.value;
        const instance = editing.value;
        if (entry === undefined) {
            return;
        }
        clear();
        const opening = openingName(entry, instance, capabilities.value, device.value);
        name.value = opening.name;
        nameEdited.value = opening.chosen;
        // Seed is the live config plus dev autofill; credentials aren't included (see keptSecrets).
        Object.assign(values, openingAnswers(entry, instance, recommendationFor(entry.id)?.prefill ?? {}, host.newDeviceGrants?.value), rememberedSecrets(entry));
        keptSecrets.value = new Set(instance?.secrets ?? []);
        advancedOpen.value = host.advanced?.value === true || foldHoldsChoice(entry, values);
        seeded.value = answersKey(values);
        restoreSignIns(signInForm(entry.id, instance?.id), values);
    };
    // Re-seeds the form whenever the URL's tile or connection changes, so a deep link to an edit works. Keyed on ids
    // rather than objects: both come from the live list, and watching objects would empty the form on every refetch.
    // `device` rides along: arriving at a tile already open (Connect on one of its own machine rows) changes nothing else.
    watch([() => selected.value?.id, () => editing.value?.id, device], seed, { immediate: true });
    // The guardrails answering after it opened: a new computer's form nobody has touched yet opens again on them.
    unfoldAtAdvanced(host.advanced, advancedOpen);
    watch(() => host.newDeviceGrants?.value, () => (selected.value?.kind === `device` && !editing.value && answersKey(values) === seeded.value ? seed() : undefined));
    // Only the opening: the row closing under an add that just landed (the tile's first connection, listed mid-write)
    // must leave the form it is still writing alone.
    watch(() => host.adding?.value === true, (open) => (open ? seed() : undefined));

    const finishName = (): void => {
        if (namePreview.value !== undefined) {
            name.value = savedName.value;
        }
        touched.add(`name`);
    };
    // Runs on blur, when a field's value is done: trims a pasted newline, adds a scheme to a bare host, keeps only a
    // port's digits. Written back into the box so the reader sees the correction.
    const finishField = (field: CapabilityField): void => {
        values[field.key] = normalizeFieldValue(field, values[field.key] ?? ``);
        touched.add(field.key);
    };
    // Editing by hand outdates the paste summary, and a Test's answer, which was about the values before the edit.
    const onFieldInput = (field: CapabilityField): void => {
        delete pasteNotes[field.key];
        if (probeResult.value?.checked === true) {
            probeResult.value = undefined;
        }
    };
    // A paste recognisably holding more than one field (an ssh command, connection string, deep link, known-provider
    // email) fills every field it can and notes where; anything else falls through to an ordinary paste.
    const onFieldPaste = (field: CapabilityField, event: ClipboardEvent): void => {
        const entry = selected.value;
        const text = event.clipboardData?.getData(`text`) ?? ``;
        if (entry === undefined || text.trim() === ``) {
            return;
        }
        const expansion = expandPaste(entry, field, values, text);
        if (expansion === undefined) {
            // A token or URL pasted with a line break, spaces or an invisible character at it lands cleaned (cleanedPaste),
            // at the caret, so the box holds exactly what a Test and the save will send.
            const cleaned = cleanedPaste(field, text);
            if (cleaned !== undefined) {
                event.preventDefault();
                values[field.key] = splicedAtCaret(values[field.key] ?? ``, event, cleaned);
                onFieldInput(field);
            }
            return;
        }
        event.preventDefault();
        Object.assign(values, expansion.values);
        pasteNotes[field.key] = expansion.summary;
    };
    const refusal = (field: CapabilityField) =>
        fieldRefusal(field, values[field.key], keptSecrets.value, { touched: touched.has(field.key), attempted: attempted.value });
    // Defined only while a URL field points at the container itself; the one-click localhost fix.
    const fieldUrlFix = (field: CapabilityField): string | undefined => containerUrlFix(field, values[field.key]);

    // A device's access as a posture: a preset sets all the switches at once; a hand-tuned mix matches no preset.
    const hostPresetOptions = hostPresets().map((preset) => ({ value: preset.key, label: preset.label }));

    const canSubmit = computed(
        () => selected.value !== undefined && !nameCollision.value && formComplete(selected.value, values, name.value, keptSecrets.value),
    );

    return {
        name,
        nameEdited,
        savedName,
        namePreview,
        nameCollision,
        nameHeld,
        nameProblem,
        values,
        keptSecrets,
        attempted,
        shaking,
        pasteNotes,
        advancedOpen,
        probeResult,
        canSubmit,
        changed: computed(() => answersKey(values) !== seeded.value),
        finishName,
        finishField,
        onFieldInput,
        onFieldPaste,
        fieldAlarm: (field: CapabilityField): string | undefined => refusal(field).alarm,
        fieldQuiet: (field: CapabilityField): boolean => refusal(field).quiet,
        // Green check beside a label for values a rule can vouch for (a URL that parses, a full sha, a port in range).
        fieldChecked: (field: CapabilityField): boolean => fieldVerified(field, values[field.key]),
        fieldUrlFix,
        applyUrlFix: (field: CapabilityField): void => {
            const fix = fieldUrlFix(field);
            if (fix !== undefined) {
                values[field.key] = fix;
            }
        },
        // What a WireGuard blob actually holds, read live so the check happens in the box, not after a failed connect.
        fieldConfSummary: (field: CapabilityField) => {
            const entry = selected.value;
            return entry !== undefined && summarisesWireguard(entry, field) ? wireguardSummary(values[field.key]) : undefined;
        },
        fieldPlaceholder: (field: CapabilityField): string | undefined => placeholderFor(field, values[field.key], keptSecrets.value),
        // Main fields are the tile's actual questions; advanced ones fold behind one line.
        mainFields: (entry: CapabilityCatalogEntry) => fieldsOf(entry, values, { advanced: false, hosted: host.hosted?.value === true }),
        advancedFields: (entry: CapabilityCatalogEntry) => fieldsOf(entry, values, { advanced: true, hosted: host.hosted?.value === true }),
        versionToken: computed(() => versionReadToken(values, keptSecrets.value)),
        // What the answers compose into (a spending policy, a RAM bill), kept current with what submit agrees to.
        formSummary: computed(() => slotsOf(selected.value?.kind).answersSummary?.(values)),
        liveEffects: computed(() => (selected.value === undefined ? [] : formEffects(selected.value, values, name.value, contributionOf, manifestOf))),
        hostPresetOptions,
        applyHostPreset: (key: string): void => {
            const preset = hostPresets().find((candidate) => candidate.key === key);
            if (preset !== undefined) {
                Object.assign(values, preset.grants);
            }
        },
        applyRegistryPick: registryPicker({ name, nameEdited, values }),
        // Fills the form from an imported FortiClient connection, whose credentials FortiClient encrypts: `needs` marks
        // what still needs typing, and an open edit's old password must not silently apply to the imported gateway.
        pickForticlient: (connection: ForticlientConnection): void => {
            name.value = connection.id;
            nameEdited.value = true;
            keptSecrets.value = new Set<string>();
            Object.assign(values, forticlientAnswers(selected.value?.fields ?? [], connection));
            // Land on the fields still needed, not the top of the form.
            touched.clear();
        },
        pickLinked: linkedPicker({ name, nameEdited, keptSecrets, values, touched }),
        auditable: computed(() => auditOffered(selected.value?.kind, values)),
        updateFrom: computed(() => replacedPin(selected.value?.kind, editing.value, values)),
        // After a Test that failed, the press says what it now does: keeps a connection its own service just refused. It
        // stays a press, since a Test can fail for reasons the connection outlives (a server asleep, a network only the
        // agent reaches).
        submitLabel: computed(() =>
            probeResult.value?.checked === true && !probeResult.value.ok
                ? submitAnywayWord(editing.value !== undefined)
                : submitWord(editing.value !== undefined),
        ),
        // Every box counts as visited from a submit on; a refusal past this point is one the reader is shown.
        touchAll: (): void => {
            touched.add(`name`);
            if (selected.value === undefined) {
                return;
            }
            for (const field of shownFields(selected.value, values)) {
                touched.add(field.key);
            }
        },
        // The submit as refused: raise the alarm tier, so from here on a required-but-empty box is the thing actually
        // blocking the reader and is allowed to say so in red, and make the refusal visible.
        refuse: (entry: CapabilityCatalogEntry): void => {
            attempted.value = true;
            if (refusedInFold(entry, values, keptSecrets.value)) {
                advancedOpen.value = true;
            }
            shaking.value = false;
            void nextTick(() => {
                shaking.value = true;
            });
        },
        ...presser(pressedAs, nameEdited),
        // The service has named the account: a name nobody typed yet follows it (`github-ada`, not `github-2`).
        heardWho: (entry: CapabilityCatalogEntry, who: string): void => {
            probedWho.value = who;
            resuggest(entry);
        },
    };
};

export type CapabilityForm = ReturnType<typeof useCapabilityForm>;

// A file dropped outside the FortiClient import zone would navigate the tab away with a half-filled form; the page
// swallows page-wide drags, and the zone's own handler still gets its file.
export const swallowFileDrag = (event: DragEvent): void => {
    if (event.dataTransfer?.types.includes(`Files`) === true) {
        event.preventDefault();
    }
};
