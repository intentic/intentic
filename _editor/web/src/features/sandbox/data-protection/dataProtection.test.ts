import type { DataFlow, Measure, PresetItem } from "@intentic/sandbox-contract/schemas/compliance";
import {
    groupPlaces,
    planProtections,
    statusTone,
    stepCounts,
} from "./dataProtection";

// The data protection page's table: each recommendation filed under the protection it changes, every protection in the
// bucket of what the reader can do about it, what each step's tile counts, places in the page's order with their facts,
// catalog keys derived from the daemon's ids, and a preset value worded the way its setting means it.

const flow = (id: string, group: DataFlow[`group`], active: boolean): DataFlow => ({
    id,
    group,
    kind: `connector`,
    name: id,
    hosts: [],
    active,
    personalData: `possible`,
    shield: `none`,
});

const item = (id: string, group: PresetItem[`group`], extra: Partial<PresetItem> = {}): PresetItem => ({
    id,
    group,
    current: null,
    proposed: null,
    changes: true,
    available: true,
    owner: false,
    ...extra,
});

const measure = (id: Measure[`id`], status: Measure[`status`], category: Measure[`category`] = `confidentiality`): Measure => ({
    id,
    category,
    status,
    facts: {},
    preset: false,
});

it(`puts what the preset would change first, what is on last, and everything else between`, () => {
    const plan = planProtections(
        [
            measure(`audit`, `on`, `accountability`),
            measure(`retention`, `off`, `minimisation`),
            measure(`privacy-shield`, `off`),
            measure(`areas`, `off`),
            measure(`sign-in`, `on`),
            measure(`command-judge`, `on`, `integrity`),
        ],
        [
            item(`retention.cacheDays`, `retention`),
            item(`retention.transcriptDays`, `retention`),
            item(`privacy.mode`, `privacy`),
            item(`audit.retentionDays`, `audit`),
            // Already as proposed: nothing to apply, so its protection reads as it stands.
            item(`commandJudge`, `judge`, { changes: false }),
        ],
        true,
    );
    // In the documents' category order, not the report's.
    expect(plan.preset.map((entry) => entry.measure.id)).toEqual([`privacy-shield`, `retention`, `audit`]);
    expect(plan.preset[1]?.changes.map((entry) => entry.id)).toEqual([`retention.cacheDays`, `retention.transcriptDays`]);
    expect(plan.more.map((entry) => entry.measure.id)).toEqual([`areas`]);
    expect(plan.inPlace.map((entry) => entry.id)).toEqual([`sign-in`, `command-judge`]);
});

it(`keeps a protection that is on in place where the preset is only on offer`, () => {
    const plan = planProtections(
        [measure(`audit`, `on`, `accountability`), measure(`retention`, `off`, `minimisation`), measure(`areas`, `off`)],
        [item(`audit.retentionDays`, `audit`), item(`retention.transcriptDays`, `retention`)],
        false,
    );
    expect(plan.inPlace.map((entry) => entry.id)).toEqual([`audit`]);
    expect(plan.preset.map((entry) => entry.measure.id)).toEqual([`retention`, `audit`]);
    expect(plan.more.map((entry) => entry.measure.id)).toEqual([`areas`]);
    // Off is a choice there, and a warning only where switching it on is recommended.
    expect([statusTone(`off`, false), statusTone(`off`, true)]).toEqual([`neutral`, `warning`]);
});

it(`keeps a recommendation this sandbox cannot take beside its protection, with nothing to tick`, () => {
    const plan = planProtections([measure(`privacy-names`, `off`)], [item(`privacy.names`, `privacy`, { available: false })], true);
    expect(plan.preset).toEqual([]);
    expect(plan.more.map((entry) => [entry.measure.id, entry.unavailable.map((unable) => unable.id)])).toEqual([[`privacy-names`, [`privacy.names`]]]);
});

it(`counts what each step's tile says before it is opened`, () => {
    const counts = stepCounts(
        [measure(`audit`, `on`), measure(`areas`, `off`), measure(`sign-in`, `on`)],
        [
            { ...flow(`claude`, `models`, true), thirdCountry: true },
            { ...flow(`ingress`, `platform`, true), thirdCountry: true, question: `ingress-region` },
            { ...flow(`mail`, `messaging`, false), thirdCountry: true, question: `mail-operator` },
        ],
        [item(`privacy.mode`, `privacy`), item(`privacy.names`, `privacy`, { available: false }), item(`commandJudge`, `judge`, { changes: false })],
    );
    // A place not in use asks the office nothing and transfers nothing yet; a change the sandbox cannot take is not one to apply.
    expect(counts).toEqual({ protectionsOn: 2, protections: 3, changes: 1, places: 2, outsideEea: 2, questions: 1 });
});

it(`gathers the places in use into a row per kind of place, naming who receives each once`, () => {
    const model = (id: string, extra: Partial<DataFlow>): DataFlow => ({ ...flow(id, `models`, true), kind: `model-provider`, ...extra });
    const groups = groupPlaces([
        model(`claude`, { operator: `Anthropic PBC`, region: `US` }),
        // The sandbox does not know who runs it, so it goes by its own name and no country.
        model(`cursor`, { name: `Cursor` }),
        model(`qwen`, { kind: `local-model`, name: `qwen`, shield: `local`, region: `this machine` }),
        { ...flow(`github`, `connectors`, true), name: `GitHub` },
        { ...flow(`github-work`, `connectors`, true), name: `GitHub` },
        { ...flow(`push`, `platform`, true), kind: `push-notifications`, name: `push`, hosts: [`fcm.googleapis.com`] },
    ]);
    expect(groups.map(({ group, places }) => [group, places.map(({ name, where }) => [name, where])])).toEqual([
        [
            `models`,
            [
                [`Anthropic PBC`, `US`],
                [`Cursor`, undefined],
                [`qwen`, `stays on this server`],
            ],
        ],
        [`connectors`, [[`GitHub`, undefined]]],
        [`platform`, [[`Push notifications`, undefined]]],
    ]);
});
