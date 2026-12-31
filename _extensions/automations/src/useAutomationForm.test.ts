import { AUTOMATION_JOB_SETUP, type Automation, type AutomationTemplate, BUILT_IN_WATCH_KINDS } from "@intentic/sandbox-contract/schemas/automations";
import { ZoneSchema } from "@intentic/sandbox-contract/time";
import { extensionIdOf } from "@intentic/extension-manifest";
import { localInputOf } from "@intentic/extension-ui/format";
import { registerExtensionMessages } from "@intentic/extension-ui/i18n";
import { computed, nextTick } from "vue";
import type { AvailableSource } from "./catalog";
import { messages } from "./i18n";
import { manifest } from "./manifest";
import { useAutomationForm } from "./useAutomationForm";

await registerExtensionMessages(extensionIdOf(manifest), messages);

const NOW = new Date(2026, 9, 7, 12).getTime();
const HOUR = 3_600_000;
beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(NOW);
});
afterEach(() => {
    jest.useRealTimers();
});

// Vouches for who is writing, so sender rules are drawn on it, and there is somebody to answer.
const DISCORD: AvailableSource = {
    provider: `discord`,
    label: `Discord`,
    enabled: true,
    available: true,
    requires: [],
    events: [{ value: `message`, label: `Messages` }],
    channel: { label: `Channel`, placeholder: `all channels` },
    sender: { label: `User ID`, placeholder: `an id` },
    starterPrompt: `Handle Discord messages.`,
};
// Nobody is behind it.
const CI: AvailableSource = {
    provider: `ci`,
    label: `CI/CD`,
    enabled: true,
    available: true,
    requires: [],
    events: [{ value: `pipeline_failed`, label: `Pipeline failed` }],
    channel: { label: `Repository`, placeholder: `all repos` },
    starterPrompt: `Handle CI results.`,
    unanswered: true,
};
const REVIEW: AutomationTemplate = {
    id: `review-agent-work`,
    title: `Review agent work`,
    requires: [],
    trigger: { kind: `workspace`, event: `turn.settled` },
    guard: `test "$(git diff --numstat | wc -l)" -gt 0`,
    prompt: `An agent just finished a turn. Review its diff.`,
    chore: true,
};
const ASSISTANT: AutomationTemplate = {
    id: `team-assistant`,
    title: `Team assistant`,
    requires: [`discord`],
    trigger: { kind: `listener`, provider: `discord`, eventType: `message`, mentioned: true },
    prompt: `You are this workspace's teammate on Discord.`,
};
const PAGE_CHANGES: AutomationTemplate = {
    id: `page-changes`,
    title: `When a page changes`,
    requires: [],
    trigger: { kind: `schedule`, cron: `7 * * * *` },
    source: { kind: `url`, url: `https://example.com/status` },
    fireOn: `change`,
    until: `first-fire`,
    target: { kind: `notify` },
    prompt: `The page you were watching changed.`,
    note: `checks hourly`,
};

const NIGHTLY: Automation = { id: `nightly`, trigger: { kind: `schedule`, cron: `0 5 * * *` }, prompt: `Sweep.`, enabled: true };

const formState = () =>
    useAutomationForm(
        computed(() => [DISCORD, CI]),
        computed(() => [REVIEW, ASSISTANT, PAGE_CHANGES]),
        computed(() => ZoneSchema.parse(`Europe/Warsaw`)),
        computed(() => BUILT_IN_WATCH_KINDS),
    );
const loaded = (automation: Automation) => {
    const state = formState();
    state.load(automation);
    return state;
};
const filled = () => {
    const state = formState();
    Object.assign(state.form, { id: `watch`, prompt: `Look.` });
    return state;
};

it(`forgets how long a message may wait once pointed at one nobody keeps`, () => {
    const { form, build } = loaded({ ...NIGHTLY, trigger: { kind: `listener`, provider: `google`, eventType: `mail`, maxDelayMinutes: 45 } });
    Object.assign(form, { provider: `discord`, eventType: `message` });
    expect(build().trigger).toEqual({ kind: `listener`, provider: `discord`, eventType: `message` });
});

// Opening a stored automation and saving it unchanged must not change what it does: each of these holds something the form
// draws nowhere, reads differently, or stores by leaving out.
it.each<[string, Partial<Automation>]>([
    [
        `a retired workspace moment, never re-pointed at one the owner did not choose`,
        { trigger: { kind: `workspace`, event: `deps.broken`, repo: `web` }, chore: true },
    ],
    [
        `a schedule's session bar, safeguard fallback and work kept separate`,
        { trigger: { kind: `schedule`, cron: `0 5 * * *`, afterSessions: 30 }, safeguardFallback: true, keepSeparate: true },
    ],
    [`a schedule on a clock of its own`, { trigger: { kind: `schedule`, cron: `0 9 * * *`, tz: ZoneSchema.parse(`Asia/Tokyo`) } }],
    [
        `how long its mail may wait, whatever this catalogue says of its source`,
        { trigger: { kind: `listener`, provider: `google`, eventType: `mail`, maxDelayMinutes: 45 } },
    ],
    [`a one-time wake`, { trigger: { kind: `once`, at: NOW + 3 * HOUR } }],
    [`a switched-off webhook with its daily ceiling`, { trigger: { kind: `event`, dailyMax: 40 }, enabled: false }],
    [
        `a list of its own models from before rungs`,
        {
            models: [
                { provider: `claude`, model: `claude-sonnet-4-6` },
                { provider: `codex`, model: `gpt-5.3-codex` },
            ],
            account: `reliable-account`,
        },
    ],
    [
        `a watch, its end date off the minute`,
        {
            trigger: { kind: `schedule`, cron: `17 */6 * * *` },
            source: { kind: `npm`, package: `bun`, range: `>=1.4.3` },
            fireOn: `change`,
            until: `first-fire`,
            expiresAt: NOW + 168 * HOUR + 12_345,
            target: { kind: `conversation`, conversationId: `c-armed-it` },
            note: `Bun 1.4.3 is published`,
        },
    ],
    [
        `who may talk to it, as whom, and what everyone else gets`,
        {
            trigger: { kind: `listener`, provider: `discord`, eventType: `message` },
            actsAs: `customer-service`,
            runAs: `support-service`,
            senders: {
                rules: [
                    { label: `The boss`, ids: [`u-mark`] },
                    {
                        ids: [`u-martha`, `u-annie`],
                        groups: [`r-support`],
                        actsAs: `customer-service`,
                        runAs: `special-service`,
                        requireApproval: true,
                    },
                ],
                others: `hold`,
            },
        },
    ],
    [
        `a secured Visitor chat`,
        {
            trigger: { kind: `listener`, provider: `webchat`, eventType: `message`, allowedOrigins: [`https://example.com`] },
            webchat: {
                access: `google`,
                requireName: true,
                antiBot: `turnstile`,
                turnstileSiteKey: `site-key`,
                turnstileSecret: `secret-key`,
                googleClientId: `client-id`,
                answeredBy: `person`,
                agentAfterSeconds: 45,
                title: `Support`,
                greeting: `Hello`,
                aiDisclosure: false,
                aiDisclosureText: `You are talking to AI.`,
                accent: `#123456`,
                position: `bottom-left`,
                dailyMessageMax: 40,
                conversationMessageMax: 8,
                sessionTtlMinutes: 30,
            },
            // Narrower than its role; editing must not widen a security boundary.
            allowedTools: [`Read`],
            actsAs: `visitor-chat`,
            holdForSeconds: 20,
            enabled: false,
        },
    ],
])(`saves %s as it was stored`, (_name, fields) => {
    const automation: Automation = { ...NIGHTLY, ...fields };
    const { build, valid } = loaded(automation);
    expect(build()).toEqual(automation);
    expect(valid.value).toBe(true);
});

// Each default is stored by leaving the field out, so what follows a setting (the sandbox's clock, the owner's authority)
// still follows it.
it(`takes a cleared setting off the record`, () => {
    const { form, build, effectiveZone } = loaded({
        ...NIGHTLY,
        trigger: { kind: `schedule`, cron: `0 5 * * *`, afterSessions: 30, tz: ZoneSchema.parse(`Asia/Tokyo`) },
        safeguardFallback: true,
        keepSeparate: true,
        note: `Old`,
        runAs: `review-service`,
        actsAs: `reviewer`,
    });
    Object.assign(form, { afterSessions: 0, tz: ``, safeguardFallback: false, keepSeparate: false, note: `   `, runAs: `` });
    expect(build()).toEqual({ ...NIGHTLY, actsAs: `reviewer` });
    expect<string>(effectiveZone.value).toBe(`Europe/Warsaw`);
});

it(`stores who answers a Visitor chat, and forgets the wait nobody asked for`, () => {
    const chat = (webchat: Automation[`webchat`]): Automation => ({
        ...NIGHTLY,
        trigger: { kind: `listener`, provider: `webchat`, eventType: `message`, allowedOrigins: [`https://example.com`] },
        actsAs: `visitor-chat`,
        webchat: { access: `public`, antiBot: `pow`, ...webchat },
    });
    const { form, build } = loaded(chat({}));
    expect([form.answers, form.agentAfterSeconds]).toEqual([`agent`, 60]);
    form.answers = `either`;
    expect(build()).toEqual(chat({ answeredBy: `person`, agentAfterSeconds: 60 }));
    form.answers = `person`;
    expect(build()).toEqual(chat({ answeredBy: `person` }));
    form.answers = `agent`;
    expect(build()).toEqual(chat({}));
});

it.each<[string, (state: ReturnType<typeof filled>) => void, RegExp]>([
    [`a one-time wake with no moment`, ({ form }) => void (form.kind = `once`), /Pick the date and time/],
    [`a moment already gone`, ({ form }) => void Object.assign(form, { kind: `once`, onceAt: localInputOf(NOW - HOUR) }), /already passed/],
    [`an end date already gone`, ({ form }) => void (form.expiresAt = localInputOf(NOW - HOUR)), /already passed/],
    [`a check with no command`, ({ form }) => void (form.condition = `guard`), /Write the command/],
    [`a page with no address`, ({ form }) => void Object.assign(form, { condition: `url`, pageUrl: `example.com` }), /http/],
    [
        `a pattern that does not compile`,
        ({ form }) => void Object.assign(form, { condition: `url`, pageUrl: `https://a.com`, pageSelect: `v(\\d+` }),
        /does not compile/,
    ],
    [`a contributed kind without what it requires`, ({ form }) => void (form.condition = `npm`), /Package is required/],
    [
        `a contributed kind's field out of shape`,
        ({ form }) => void Object.assign(form, { condition: `github-release`, watchParams: { "github-release": { repo: `bun` } } }),
        /must look like owner\/name/,
    ],
    [`a kind no extension here checks`, ({ form }) => void (form.condition = `pypi`), /pypi/],
    [`a conversation not named`, ({ form }) => void (form.target = `conversation`), /conversation to continue/],
    [`an assistant with no owner`, ({ form }) => void (form.target = `assistant`), /whose assistant/],
    [
        `a sender rule naming nobody`,
        ({ form, addSenderRule }) => {
            Object.assign(form, { kind: `listener`, senders: true });
            addSenderRule();
        },
        /at least one person or group/,
    ],
    [`a Visitor chat on no site`, ({ form }) => void Object.assign(form, { kind: `listener`, provider: `webchat` }), /site/],
    [
        `a site that is no origin, which would admit nobody`,
        ({ form }) => void Object.assign(form, { kind: `listener`, provider: `webchat`, origins: `https://a.com\nhttps://b.com/shop` }),
        /https:\/\/b\.com\/shop/,
    ],
])(`refuses %s, and says so`, (_name, break_, words) => {
    const state = filled();
    expect(state.valid.value).toBe(true);
    break_(state);
    const said = [
        state.onceError,
        state.expiresError,
        state.conditionError,
        state.conversationError,
        state.memberError,
        state.sendersError,
        state.originsError,
    ];
    expect(said.map((error) => error.value).filter((error) => error !== undefined)).toEqual([expect.stringMatching(words)]);
    expect(state.valid.value).toBe(false);
    expect(state.watchSource.value).toBeUndefined();
});

// The prompt was written for its trigger: the form's own words follow it, the owner's never move.
it(`rewrites the prompt with the trigger only while it is the form's own`, async () => {
    const { form, staleStarter } = formState();
    form.kind = `listener`;
    await nextTick();
    expect(form.prompt).toBe(`Handle Discord messages.`);
    form.provider = `ci`;
    await nextTick();
    expect(form.prompt).toBe(`Handle CI results.`);
    form.kind = `event`;
    await nextTick();
    expect(form.prompt).toBe(``);

    form.prompt = `Only tell me about deploys to main.`;
    form.kind = `listener`;
    await nextTick();
    expect(form.prompt).toBe(`Only tell me about deploys to main.`);
    expect(staleStarter.value).toBeUndefined();
});

it(`names a stored starter written for another source, and swaps it only on request`, async () => {
    const { form, staleStarter, applyStarter } = loaded({
        ...NIGHTLY,
        trigger: { kind: `listener`, provider: `ci` },
        prompt: `Handle Discord messages.`,
    });
    await nextTick();
    expect(form.prompt).toBe(`Handle Discord messages.`);
    expect(staleStarter.value?.label).toBe(`Discord`);
    applyStarter();
    expect(form.prompt).toBe(`Handle CI results.`);
    expect(staleStarter.value).toBeUndefined();
});

describe(`a template`, () => {
    it(`prefills all it carries but its card's note, and starts where any new automation does`, async () => {
        const state = formState();
        state.loadTemplate(PAGE_CHANGES);
        const { trigger, source, fireOn, until, target, prompt, id } = PAGE_CHANGES;
        expect(state.build()).toEqual({ id, trigger, source, fireOn, until, target, prompt, enabled: true });
        state.loadTemplate(ASSISTANT);
        await nextTick();
        expect(state.build()).toEqual({
            id: ASSISTANT.id,
            trigger: ASSISTANT.trigger,
            prompt: ASSISTANT.prompt,
            setup: AUTOMATION_JOB_SETUP,
            enabled: true,
        });
    });

    it(`leaves nothing of the form before it behind`, () => {
        const state = loaded({
            ...NIGHTLY,
            trigger: { kind: `schedule`, cron: `0 9 * * *`, tz: ZoneSchema.parse(`Asia/Tokyo`), afterSessions: 3 },
            guard: `true`,
            safeguardFallback: true,
            group: `Chores`,
            models: [{ provider: `claude`, model: `claude-sonnet-4-6` }],
        });
        state.loadTemplate(PAGE_CHANGES);
        const fresh = formState();
        fresh.loadTemplate(PAGE_CHANGES);
        expect(state.build()).toEqual(fresh.build());
        expect(state.form).toEqual(fresh.form);
    });

    // A diff-size check left on a Discord listener is a row that never fires and never says why.
    it(`takes its check with it when the trigger moves off it, but not one the owner typed`, async () => {
        const { form, loadTemplate, build } = formState();
        loadTemplate(REVIEW);
        await nextTick();
        expect(build().guard).toBe(REVIEW.guard);
        form.kind = `listener`;
        await nextTick();
        expect(form.prompt).toBe(`Handle Discord messages.`);
        expect(build().guard).toBeUndefined();

        loadTemplate(REVIEW);
        await nextTick();
        form.guard = `test -s inbox.txt`;
        form.kind = `listener`;
        await nextTick();
        expect(build().guard).toBe(`test -s inbox.txt`);
    });
});

it(`gives a Visitor chat that names no role the visitor chat's, and leaves a chosen one alone`, () => {
    const { form, build } = filled();
    Object.assign(form, { kind: `listener`, provider: `webchat`, origins: `https://example.com/` });
    expect(build()).toMatchObject({ actsAs: `visitor-chat`, trigger: { allowedOrigins: [`https://example.com`] } });
    form.actsAs = `support-guest`;
    expect(build().actsAs).toBe(`support-guest`);
});

it(`writes sender rules only while they are on and the source vouches for who writes`, () => {
    const { form, build } = filled();
    Object.assign(form, {
        kind: `listener`,
        senders: true,
        senderRules: [{ label: ``, ids: `u-mark, u-ann`, groups: ``, actsAs: ``, runAs: ``, requireApproval: false }],
    });
    expect(build().senders).toEqual({ rules: [{ ids: [`u-mark`, `u-ann`] }], others: `ignore` });
    form.senders = false;
    expect(build().senders).toBeUndefined();
    Object.assign(form, { senders: true, provider: `ci` });
    expect(build().senders).toBeUndefined();
});

// Where its new agents run is its job's rung on Sandbox ▸ Agent ▸ Jobs, kept there and not in the record: a save names one
// only when it was chosen here, since the Jobs page may have moved the job since the list was read.
describe(`the rung it runs on`, () => {
    it(`is named for a new automation, and for a stored one only once it is changed here`, () => {
        expect(filled().build().setup).toBe(AUTOMATION_JOB_SETUP);
        const { form, build } = loaded({ ...NIGHTLY, setup: `high` });
        expect(form.setup).toBe(`high`);
        expect(build()).toEqual(NIGHTLY);
        form.setup = `low`;
        expect(build().setup).toBe(`low`);
    });

    it(`leaves a list of its own models behind once picked`, () => {
        const { form, build } = loaded({ ...NIGHTLY, models: [{ provider: `claude`, model: `claude-sonnet-4-6` }], account: `reliable-account` });
        form.setup = `medium`;
        expect(build()).toEqual({ ...NIGHTLY, setup: `medium` });
    });

    it(`is named by nothing that starts no agent, and waits for a switch back to one`, () => {
        const { form, build } = loaded({ ...NIGHTLY, target: { kind: `notify` } });
        expect(build()).toEqual({ ...NIGHTLY, target: { kind: `notify` } });
        form.target = `agent`;
        expect(build()).toEqual({ ...NIGHTLY, setup: AUTOMATION_JOB_SETUP });
    });
});

// A listener answers whoever wrote, so the daemon refuses any other target there; nobody waits on a CI run.
it(`keeps a picked target only where the trigger offers it`, () => {
    const { form, targetKinds, build } = filled();
    Object.assign(form, { target: `assistant`, member: `jo@acme.dev`, kind: `listener`, provider: `ci` });
    expect(build().target).toEqual({ kind: `assistant`, member: `jo@acme.dev` });
    form.target = `notify`;
    expect(build().target).toBeUndefined();
    Object.assign(form, { target: `assistant`, provider: `discord` });
    expect(targetKinds.value).toEqual([`agent`]);
    expect(build().target).toBeUndefined();
});

// One check at a time, as the daemon has it, whatever the other kinds' boxes still hold.
it.each<[string, Record<string, unknown>, Partial<Automation>]>([
    [`none, with no change to fire on`, { condition: `none` }, {}],
    [`a command, trimmed`, { condition: `guard` }, { guard: `./new-release`, fireOn: `change` }],
    [`a page and its pattern`, { condition: `url` }, { source: { kind: `url`, url: `https://example.com`, select: `v(\\d+)` }, fireOn: `change` }],
    [`a contributed kind's filled parameters`, { condition: `npm` }, { source: { kind: `npm`, package: `bun` }, fireOn: `change` }],
    [
        `a contributed kind's switch only when on`,
        { condition: `github-release` },
        { source: { kind: `github-release`, repo: `oven-sh/bun` }, fireOn: `change` },
    ],
])(`writes one check: %s`, (_name, picked, written) => {
    const { form, build } = filled();
    Object.assign(form, {
        guard: `  ./new-release `,
        pageUrl: `https://example.com`,
        pageSelect: `v(\\d+)`,
        watchParams: { npm: { package: ` bun `, range: `` }, "github-release": { repo: `oven-sh/bun`, prereleases: false } },
        fireOn: `change`,
        ...picked,
    });
    const { guard, source, fireOn } = build();
    expect({ guard, source, fireOn }).toEqual({ guard: undefined, source: undefined, fireOn: undefined, ...written });
});

it(`retires on an end date or the first fire, neither of which a one-time wake takes`, () => {
    const { form, build } = filled();
    Object.assign(form, { stopAfterFirst: true, expiresAt: localInputOf(NOW + 48 * HOUR), onceAt: localInputOf(NOW + HOUR) });
    expect(build()).toMatchObject({ until: `first-fire`, expiresAt: NOW + 48 * HOUR });
    form.kind = `once`;
    expect(build()).toEqual({ id: `watch`, prompt: `Look.`, enabled: true, setup: AUTOMATION_JOB_SETUP, trigger: { kind: `once`, at: NOW + HOUR } });
});

// A new automation half written went with a phone's Back (2026-12-26).
it(`stands as it was left when its words are put back into a new form, all but its secret`, () => {
    const left = filled();
    Object.assign(left.form, { id: `nightly-look`, kind: `schedule`, prompt: `Look at the logs.`, turnstileSecret: `0x4AAA-secret` });
    left.schedule.time = `03:15`;
    const words = JSON.parse(JSON.stringify(left.words()));
    expect(JSON.stringify(words)).not.toContain(`0x4AAA-secret`);

    const back = filled();
    back.restore(words);
    expect(back.form).toMatchObject({ id: `nightly-look`, kind: `schedule`, prompt: `Look at the logs.`, turnstileSecret: `` });
    expect(back.schedule.time).toBe(`03:15`);
    expect(back.words()).toEqual(words);
});
