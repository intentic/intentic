import type { DataFlow, Measure, PresetItem } from "@intentic/sandbox-contract/schemas/compliance";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { repoRoot } from "@intentic/constants/node";
import { ExtensionManifestSchema } from "@intentic/extension-manifest";
import { legacyOutwardActions } from "../guardrails/outwardActions";
import { page } from "@intentic/sandbox-contract/app-routes";
import {
    actionLabel,
    documentLanguageFor,
    flowFacts,
    flowTitle,
    groupPlaces,
    keyOf,
    MEASURE_LINKS,
    measureOfItem,
    planProtections,
    presetLabel,
    presetValue,
    sortFlows,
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

it(`files each recommendation under the protection it switches`, () => {
    expect(measureOfItem(item(`privacy.mode`, `privacy`))).toBe(`privacy-shield`);
    expect(measureOfItem(item(`privacy.images`, `privacy`))).toBe(`privacy-images`);
    expect(measureOfItem(item(`privacy.names`, `privacy`))).toBe(`privacy-names`);
    expect(measureOfItem(item(`retention.cacheDays`, `retention`))).toBe(`retention`);
    expect(measureOfItem(item(`audit.retentionDays`, `audit`))).toBe(`audit`);
    expect(measureOfItem(item(`audit.recordReads`, `audit`))).toBe(`audit-reads`);
    expect(measureOfItem(item(`productAnalytics`, `analytics`))).toBe(`product-analytics`);
    expect(measureOfItem(item(`aiNotice.show`, `notice`))).toBe(`ai-notice`);
    expect(measureOfItem(item(`actionRules.slack.message.send`, `actions`))).toBe(`action-rules`);
    expect(measureOfItem(item(`admission.strangers`, `admission`))).toBe(`admission`);
    expect(measureOfItem(item(`commandJudge`, `judge`))).toBe(`command-judge`);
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

it(`lists places in use in the page's order, and those one switch would open apart`, () => {
    const list = sortFlows([flow(`b`, `web`, false), flow(`a`, `analytics`, true), flow(`c`, `web`, true), flow(`d`, `models`, true)]);
    expect(list.inUse.map((entry) => entry.id)).toEqual([`d`, `c`, `a`]);
    expect(list.idle.map((entry) => entry.id)).toEqual([`b`]);
});

it(`says a place's facts quietly, and a transfer outside the EEA as the one warning`, () => {
    const claude: DataFlow = { ...flow(`claude`, `models`, true), personalData: `yes`, shield: `masked`, thirdCountry: true, region: `US` };
    expect(flowFacts(claude, true)).toEqual([
        { text: `personal data`, tone: `info` },
        { text: `shielded`, tone: `success` },
        { text: `outside the EEA (US)`, tone: `warning` },
    ]);
    // Nothing personal travels on an update check, so what the shield does there is not said at all.
    const updates: DataFlow = { ...flow(`updates`, `maintenance`, true), personalData: `no`, region: `EU` };
    expect(flowFacts(updates, true)).toEqual([
        { text: `no personal data`, tone: `neutral` },
        { text: `EU`, tone: `neutral` },
    ]);
});

it(`says the same facts under Comfort with none of them a warning, and keeps the shield's cover green`, () => {
    const abroad: DataFlow = { ...flow(`claude`, `models`, true), personalData: `yes`, thirdCountry: true, region: `US` };
    for (const shield of [`none`, `watched`, `trusted`, `masked`] as const) {
        const facts = flowFacts({ ...abroad, shield }, false);
        expect(facts.map((fact) => fact.text)).toEqual(flowFacts({ ...abroad, shield }, true).map((fact) => fact.text));
        expect(facts.map((fact) => fact.tone)).toEqual([`neutral`, shield === `masked` ? `success` : `neutral`, `neutral`]);
    }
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

it(`names a place by its kind, and by who runs it where that adds something`, () => {
    expect(flowTitle({ ...flow(`claude`, `models`, true), kind: `model-provider`, operator: `Anthropic PBC` })).toBe(`AI model provider · Anthropic PBC`);
    expect(flowTitle({ ...flow(`search`, `web`, true), kind: `web-search`, name: `web search` })).toBe(`Web search`);
    // Neither has a host or an operator the sandbox knows of, and both have a name.
    expect(flowTitle({ ...flow(`cursor`, `models`, true), kind: `model-provider`, name: `Cursor` })).toBe(`AI model provider · Cursor`);
    expect(flowTitle({ ...flow(`posthog`, `connectors`, true), name: `PostHog` })).toBe(`Connected service · PostHog`);
    // How the sandbox is reached is named by its address, and by nothing while it has none.
    expect(flowTitle({ ...flow(`ingress`, `platform`, true), kind: `ingress`, name: `ingress` })).toBe(`Access from the internet`);
});

it(`turns the daemon's ids into catalog keys`, () => {
    expect(keyOf(`model-provider`)).toBe(`modelProvider`);
    expect(keyOf(`webchat-ai-disclosure`)).toBe(`webchatAiDisclosure`);
    expect(keyOf(`retention.transcriptDays`)).toBe(`retentionTranscriptDays`);
    expect(keyOf(`aiNotice.show`)).toBe(`aiNoticeShow`);
});

it(`words a retention of zero as forever, a switch as on or off, and no rule as allowed`, () => {
    const days = item(`retention.cacheDays`, `retention`);
    expect(presetValue(days, 0)).toBe(`kept forever`);
    expect(presetValue(days, 30)).toBe(`30 days`);
    expect(presetValue(item(`audit.retentionDays`, `audit`), 730)).toBe(`730 days`);
    expect(presetValue(item(`productAnalytics`, `analytics`), false)).toBe(`off`);
    expect(presetValue(item(`actionRules.slack.message.send`, `actions`), null)).toBe(`allowed`);
    expect(presetValue(item(`actionRules.slack.message.send`, `actions`), `hold`)).toBe(`asks first`);
});

it(`names an action rule by its action and service`, () => {
    expect(presetLabel(item(`actionRules.slack.message.send`, `actions`))).toBe(`Sending messages on Slack`);
    expect(presetLabel(item(`actionRules.agents.spawn`, `actions`))).toBe(`Starting more agents after outside content`);
    expect(presetLabel(item(`admission.strangers`, `admission`))).toBe(`Work started by a stranger (a website visitor, a bug report, another sandbox's contact request)`);
    expect(presetLabel(item(`privacy.mode`, `privacy`))).toBe(`Privacy shield`);
});

it(`writes the documents in Polish for a Polish reader and in English for anyone else`, () => {
    expect(documentLanguageFor(`pl`)).toBe(`pl`);
    expect(documentLanguageFor(`de`)).toBe(`en`);
});

// "Change" opens the setting itself wherever the editor has one, and the preset only tightens, so a measure with a home is
// sent there rather than to the panel at the foot of the page. What the whole box does with data is this page's siblings
// under Privacy & safety; a measure about one thing goes to that thing.
it(`sends each measure to where it is set: the box-wide ones to this page's siblings`, () => {
    const tab = (name: string) => page.sandboxSettings(name);
    for (const id of [`privacy-shield`, `product-analytics`] as const) {
        expect(MEASURE_LINKS.get(id)).toEqual(tab(`privacy-shield`));
    }
    // What the shield is told is that page's Advanced side, opened by landing on the shield's card.
    for (const id of [`privacy-images`, `privacy-names`, `trusted-providers`] as const) {
        expect(MEASURE_LINKS.get(id)).toEqual(page.sandboxSettings(`privacy-shield`, { hash: `setting-privacy-shield-personal-data` }));
    }
    for (const id of [`command-judge`, `action-rules`, `admission`] as const) {
        expect(MEASURE_LINKS.get(id)).toEqual(tab(`guardrails`));
    }
    expect(MEASURE_LINKS.get(`retention`)).toEqual(tab(`retention`));
    // Every setting of the audit trail, its period, whether reads are recorded and where a copy goes, is Keeping's
    // Advanced side, opened by landing on its card.
    for (const id of [`audit`, `audit-reads`, `audit-forward`] as const) {
        expect(MEASURE_LINKS.get(id)).toEqual(page.sandboxSettings(`retention`, { hash: `setting-retention-audit` }));
    }
    expect(MEASURE_LINKS.get(`ai-notice`)).toEqual(tab(`access`));
    expect(MEASURE_LINKS.get(`credential-gates`)).toEqual(page.sandboxSettings(`secrets`, { hash: `setting-secrets-new-host` }));
    expect(MEASURE_LINKS.get(`areas`)).toEqual(page.sandboxSettings(`access`, { query: { section: `shared` } }));
});

// Every action more than a read that an extension in this repository declares, as `<card id>.<action>`: what a daemon of
// this release serves to Guardrails and the preset.
const declaredActionKeys = (): string[] => {
    const extensions = join(repoRoot(import.meta.url), `_extensions`);
    return readdirSync(extensions).flatMap((name) => {
        let text: string;
        try {
            text = readFileSync(join(extensions, name, `intentic-extension.json`), `utf8`);
        } catch {
            return [];
        }
        const cards = ExtensionManifestSchema.parse(JSON.parse(text)).contributes?.capabilities ?? [];
        return cards.flatMap((card) =>
            card.kind === `cli`
                ? [...(card.broker?.actions ?? []), ...(card.commandActions ?? [])].filter((action) => action.read !== true).map((action) => `${card.id}.${action.action}`)
                : [],
        );
    });
};

it(`names every outward action the preset holds in words, not as a key`, () => {
    const older = legacyOutwardActions(new Set([`intentic.e-urzad`, `intentic.discord`, `intentic.slack`, `intentic.whatsapp`])).map(
        (action) => action.key,
    );
    const keys = [...new Set([...declaredActionKeys(), ...older, `agents.spawn`])];
    expect(keys).toEqual(
        expect.arrayContaining([
            `slack.message.send`,
            `whatsapp.message.send`,
            `whatsapp-agent.message.send`,
            `imap.message.send`,
            `microsoft365.mail.send`,
        ]),
    );
    for (const key of keys) {
        expect(presetLabel(item(`actionRules.${key}`, `actions`))).not.toMatch(/sandbox\.|imap|microsoft365|ezdrp|edoreczenia/u);
    }
    // An action this editor has no words for would read as its own key: every one declared here has them.
    for (const action of keys.filter((key) => key !== `agents.spawn`).map((key) => key.split(`.`).slice(1).join(`.`))) {
        expect(actionLabel(action)).not.toBe(action);
    }
    expect(actionLabel(`ticket.close`)).toBe(`ticket.close`);
    expect(actionLabel(`*`)).toBe(`Every action`);
    expect(presetLabel(item(`actionRules.imap.message.send`, `actions`))).toBe(`Sending messages on e-mail`);
    expect(presetLabel(item(`actionRules.whatsapp.message.send`, `actions`))).toBe(`Sending messages on WhatsApp number`);
    expect(presetLabel(item(`actionRules.whatsapp-agent.message.send`, `actions`))).toBe(`Sending messages on WhatsApp Agent`);
});
