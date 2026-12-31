import { instantOf, localInputOf } from "@intentic/extension-ui/format";
import type {
    Automation,
    AutomationSummary,
    AutomationTemplate,
    FireOn,
    Senders,
    WatchKind,
    WatchSource,
    WebchatConfig,
    WorkspaceEventKind,
} from "@intentic/sandbox-contract/schemas/automations";
import type { ModelPin } from "@intentic/sandbox-contract/schemas/agent";
import {
    AUTOMATION_JOB_SETUP,
    AutomationSchema,
    isUrlSource,
    mayWait,
    WEBCHAT_DAILY_MAX_DEFAULT,
    watchParamsProblem,
} from "@intentic/sandbox-contract/schemas/automations";
import { unwatchedPick, VISITOR_CHAT_ROLE } from "@intentic/sandbox-contract/schemas/roles";
import { asZone, type Zone } from "@intentic/sandbox-contract/time";
import { computed, type ComputedRef, reactive, shallowRef, watch } from "vue";
import { standingTarget, type TargetKind, targetDraftOf, targetKindsOf, targetOf } from "./automationTarget";
import { type AvailableSource, listenerSourceOf } from "./catalog";
import { withoutRung } from "./properties/automationWrites";
import { cronOf, defaultSchedule, parseCron, previewOf } from "./cronSchedule";
import { emptySenderRule, ruleDraftOf, ruleOf, type SenderRuleDraft, splitIds } from "./senderRuleDraft";
import { t } from "./i18n";

// Shared create/edit form: `load` and `build` round-trip, omitting fields at their defaults.

const NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/;

export type TriggerKind = `schedule` | `once` | `event` | `listener` | `workspace`;

// What decides, without a model, whether a fire goes ahead: nothing, the owner's own command, a page, or a watch kind an
// extension declares, by its id. One choice, since the daemon refuses a guard beside a source.
export type ConditionKind = `none` | `guard` | `url` | string;

// Why a typed pattern does not compile, the one thing the daemon refuses a page's `select` for; undefined when it does.
const patternProblem = (pattern: string): string | undefined => {
    try {
        // Compiled only to learn whether it can be; the daemon compiles its own each check.
        void new RegExp(pattern);
        return undefined;
    } catch (error) {
        return error instanceof Error ? error.message : String(error);
    }
};

// Written where the form says something, taken off the record where it says nothing: a default is stored as absent.
const setOrDrop = <T extends object, K extends keyof T>(record: T, key: K, value: T[K] | undefined): void => {
    if (value === undefined) {
        delete record[key];
    } else {
        record[key] = value;
    }
};
// What a text box says, trimmed; blank says nothing.
const typed = (box: string): string | undefined => box.trim() || undefined;

// What a prompt was written for: kind, plus source for a listener since payload shape differs per source (Discord's
// mentioned+channelId vs CI's branch/sha/failedJobs). Exported for the create dialog's template comparison.
export const triggerKey = (trigger: { readonly kind: TriggerKind; readonly provider?: string }): string =>
    trigger.kind === `listener` ? `listener:${trigger.provider}` : trigger.kind;

/** Who answers a Visitor chat, as the form asks it: one question over the two fields it is stored in. */
export type VisitorAnswers = `agent` | `either` | `person`;
const AGENT_AFTER_DEFAULT_SECONDS = 60;
export const visitorAnswersOf = ({ answeredBy, agentAfterSeconds }: WebchatConfig): VisitorAnswers =>
    answeredBy !== `person` ? `agent` : agentAfterSeconds === undefined ? `person` : `either`;

// A form nobody has filled in: what a new automation starts from, and what every load is made onto, so nothing of the one
// before is left in it.
const blankForm = () => ({
    kind: `schedule` as TriggerKind,
    id: ``,
    // The check before anything runs. Each kind keeps its own boxes, so flipping between kinds while deciding does
    // not lose what was typed into the others; only the picked kind reaches `build`.
    condition: `none` as ConditionKind,
    guard: ``,
    // A contributed kind's parameters, by kind, as its declared fields name them: a text box's words, a switch on or off.
    watchParams: {} as Record<string, Record<string, string | boolean>>,
    pageUrl: ``,
    pageSelect: ``,
    fireOn: `pass` as FireOn,
    // Retirement: switched off as it fires, or at an end date, as a `datetime-local` box reads it (blank is none).
    stopAfterFirst: false,
    expiresAt: ``,
    ...targetDraftOf(undefined),
    // One line on what it watches for; a notification's title and what a woken conversation reads it as.
    note: ``,
    group: ``,
    prompt: ``,
    // The rung of the model ladder (Sandbox ▸ Agent ▸ Jobs) its new agents run on, by id; blank is none. A new one
    // starts where the sandbox puts an automation nobody placed.
    setup: AUTOMATION_JOB_SETUP as string,
    // Role this wake runs as; blank means no logged-in account but the full toolbox.
    actsAs: ``,
    runAs: ``,
    // Comma-separated tool names narrowing the role; held as typed string, not array, split only at save.
    allowedTools: ``,
    requireApproval: false,
    // Whether a run its model's safeguards stop goes on with an older model instead of waiting for a person.
    safeguardFallback: false,
    // Whether what its new agents change waits for a person, even on a sandbox that lands finished work by itself.
    keepSeparate: false,
    // Whether the automation decides per person who it answers; off means everyone the trigger's filters admit.
    senders: false,
    senderRules: [] as SenderRuleDraft[],
    // What a sender no rule names gets; `ignore` to begin with, since naming people is usually done to shut
    // everyone else out.
    senderOthers: `ignore` as Senders[`others`],
    // 0 = fire instantly; positive = each fire is held, visibly and cancellably, for this many seconds.
    holdForSeconds: 0,
    // Schedule's session bar: 0 fires every occurrence; positive skips until that many new sessions have run.
    afterSessions: 0,
    // Which clock the schedule's times are meant on. Blank is not "no zone" — it is "this sandbox's zone", which
    // is what most schedules want and what keeps one setting able to move all of them at once. A value here is a
    // deliberate override for the one chore that belongs to somewhere else.
    tz: ``,
    // A one-time wake's moment, as a `datetime-local` box reads it: the reader's own wall clock, no zone. Blank
    // until they pick one, which is what `onceError` refuses to save.
    onceAt: ``,
    provider: `discord`,
    channelId: ``,
    eventType: undefined as string | undefined,
    mentioned: false,
    // How long a message may wait (`maxDelayMinutes`); undefined hears it at once.
    maxDelayMinutes: undefined as number | undefined,
    // The CI trigger's second axis; ignored by every other source.
    branch: ``,
    workspaceEvent: `turn.settled` as WorkspaceEventKind,
    repo: ``,
    // Edited as one line per site, split into a list on save.
    origins: ``,
    access: `public` as `public` | `google`,
    googleClientId: ``,
    antiBot: `pow` as `off` | `pow` | `turnstile`,
    turnstileSiteKey: ``,
    turnstileSecret: ``,
    // Who answers a visitor: the agent at once, the reader with the agent stepping in after a while, or only the reader.
    answers: `agent` as VisitorAnswers,
    agentAfterSeconds: AGENT_AFTER_DEFAULT_SECONDS,
    greeting: ``,
    aiDisclosure: true,
    aiDisclosureText: ``,
    // Blank ⇒ daemon's WEBCHAT_DAILY_MAX_DEFAULT; held as a string so an empty box differs from a typed 0.
    dailyMessageMax: ``,
    // Round-tripped, not re-derived: a clock-based chore looks identical to an external poll trigger-wise.
    chore: false,
});

/** What stands in the form, plain, for keeping while its writer is somewhere else. Its one secret is left out. */
export interface FormWords {
    readonly form: ReturnType<typeof blankForm>;
    readonly schedule: ReturnType<typeof defaultSchedule>;
    readonly touched: readonly string[];
}

// The form's own text (starters and templates) now comes from the daemon's catalogue, so it's computed per call rather
// than a module constant; a just-installed pack's template must count as form-owned text too.
// `sandboxZone` is the clock a schedule with no override of its own runs on. Passed in rather than read from
// `Intl.DateTimeFormat()` here: the browser's zone is the reader's, and the reader is not necessarily where the
// sandbox's chores are meant to happen.
export function useAutomationForm(
    sources: ComputedRef<readonly AvailableSource[]>,
    templates: ComputedRef<readonly AutomationTemplate[]>,
    sandboxZone: ComputedRef<Zone>,
    // The watch kinds extensions declare here (catalog.ts `useWatchKinds`).
    watchKinds: ComputedRef<readonly WatchKind[]>,
) {
    // Text the form put in the box (starter or template prompt); compared verbatim to detect a user edit.
    const templatePrompts = computed(() => new Set<string>(templates.value.map((template) => template.prompt)));
    // A template's guard, as opposed to one the owner typed: only the first leaves with its template's prompt.
    const templateGuards = computed(() => new Set<string>(templates.value.flatMap((template) => (template.guard === undefined ? [] : [template.guard]))));
    let original: Automation | undefined;
    // The rung its job was on when it was loaded, as the list said; blank for a new one and for one on none.
    let loadedSetup = ``;
    // The list of its own models a record from before rungs still holds, where the ladder had no room for it: what it
    // runs on until a rung is picked for it.
    const ownModels = shallowRef<readonly ModelPin[]>([]);
    const form = reactive(blankForm());
    const schedule = reactive(defaultSchedule());

    /* ---- derived ---- */

    const isVisitorChat = computed(() => form.kind === `listener` && form.provider === `webchat`);
    const listenerSource = computed(() => listenerSourceOf(sources.value, form.provider, form.eventType));

    // Drives the branch input and whether `build` writes it; undefined when the source has no branch axis.
    const branchField = computed(() => (form.kind === `listener` ? listenerSource.value.branchField : undefined));
    // Whether this source vouches for who is writing (TriggerSource.sender); without it no sender rules are drawn or
    // written, since the daemon would refuse them and the Visitor chat has its own `access`.
    const sendersOffered = computed(() => form.kind === `listener` && listenerSource.value.sender !== undefined);
    const addSenderRule = (): void => {
        form.senderRules.push(emptySenderRule());
        markTouched(`senders`);
    };
    const removeSenderRule = (index: number): void => {
        form.senderRules.splice(index, 1);
    };
    const liveSources = computed(() => sources.value.filter((source) => source.available));
    const visibleSources = computed(() =>
        listenerSource.value.available
            ? liveSources.value
            : [listenerSource.value, ...liveSources.value.filter((source) => source.provider !== form.provider)],
    );

    // Typed ceiling, or undefined to leave the default; anything not a positive integer reads as blank.
    const dailyMessageMax = computed<number | undefined>(() => {
        const max = Number(form.dailyMessageMax);
        return Number.isInteger(max) && max > 0 ? max : undefined;
    });

    const originList = computed(() =>
        splitIds(form.origins).map((origin) => origin.replace(/\/$/, ``)),
    );

    const effectiveCron = computed(() => cronOf(schedule));
    const zoneOverride = computed(() => asZone(form.tz));
    const scheduleTrigger = (): Automation[`trigger`] => ({
        kind: `schedule`,
        cron: effectiveCron.value as string,
        ...(form.afterSessions > 0 ? { afterSessions: form.afterSessions } : {}),
        // Absent rather than the resolved zone spelled out: storing the sandbox's own answer would freeze it, and
        // moving the setting afterwards would then leave every schedule behind on the old clock.
        ...(zoneOverride.value === undefined ? {} : { tz: zoneOverride.value }),
    });

    /** The clock this form's times are actually on: its own override, else the sandbox's. Never the browser's. */
    const effectiveZone = computed<Zone>(() => zoneOverride.value ?? sandboxZone.value);

    // When it fires next, on the clock the daemon fires it on (cronSchedule.ts `previewOf`).
    const cronPreview = computed(() => (form.kind === `schedule` ? previewOf(effectiveCron.value, effectiveZone.value) : undefined));

    // The moment the box currently names, or NaN for blank or half-typed. Read by both the error and the preview, so
    // the two can't disagree about what was picked.
    const onceAt = computed(() => instantOf(form.onceAt));
    // Refused rather than accepted-and-dropped: the daemon fires an overdue one-time wake on its next poll, so saving
    // one dated yesterday would not schedule anything, it would fire on the spot.
    const onceError = computed<string | undefined>(() => {
        if (form.kind !== `once`) {
            return undefined;
        }
        if (Number.isNaN(onceAt.value)) {
            return t(`useAutomationForm.pickDateTime`);
        }
        return onceAt.value <= Date.now() ? t(`useAutomationForm.momentPassed`) : undefined;
    });

    /* ---- the check, what it sets off, and when it stops ---- */

    const targetKinds = computed(() => targetKindsOf({ listens: form.kind === `listener`, unanswered: listenerSource.value.unanswered === true }));
    const targetsOffered = computed(() => targetKinds.value.length > 1);
    const effectiveTarget = computed<TargetKind>(() => standingTarget(form.target, targetKinds.value));
    // Only a new agent runs on a rung of its own: a conversation runs on its own model, a notification on none.
    const startsAgent = computed(() => effectiveTarget.value === `agent`);
    // A one-time wake retires itself as it fires, so neither way of retiring one means anything there.
    const retireOffered = computed(() => form.kind !== `once`);

    // The kind the condition names, when an extension declares it; undefined for none, a guard, a page, or a kind none here does.
    const watchKind = computed<WatchKind | undefined>(() => watchKinds.value.find((kind) => kind.id === form.condition));

    // A contributed kind's parameters as stored: text trimmed, blank left out, a switch only when on.
    const paramsOf = (kind: string): Record<string, string | true> =>
        Object.fromEntries(
            Object.entries(form.watchParams[kind] ?? {}).flatMap(([key, value]): [string, string | true][] => {
                if (value === true) {
                    return [[key, true]];
                }
                return value === false || value.trim() === `` ? [] : [[key, value.trim()]];
            }),
        );

    // The source the boxes describe, whether or not they are complete; `watchSource` is the one worth sending.
    const sourceOf = (): WatchSource | undefined => {
        switch (form.condition) {
            case `none`:
            case `guard`:
                return undefined;
            case `url`:
                return { kind: `url`, url: form.pageUrl.trim(), ...(form.pageSelect.trim() !== `` ? { select: form.pageSelect.trim() } : {}) };
            default:
                return { kind: form.condition, ...paramsOf(form.condition) };
        }
    };

    // Each kind's own refusal, said at the box rather than as the daemon's sentence after a save. A contributed kind is
    // held to its declared fields by the same rule saving applies.
    const conditionError = computed<string | undefined>(() => {
        switch (form.condition) {
            case `none`:
                return undefined;
            case `guard`:
                return form.guard.trim() === `` ? t(`useAutomationForm.guardRequired`) : undefined;
            case `url`: {
                if (!/^https?:\/\/\S+$/.test(form.pageUrl.trim()) || !URL.canParse(form.pageUrl.trim())) {
                    return t(`useAutomationForm.pageUrl`);
                }
                const problem = form.pageSelect.trim() === `` ? undefined : patternProblem(form.pageSelect.trim());
                return problem === undefined ? undefined : t(`useAutomationForm.selectInvalid`, { problem });
            }
            default:
                return watchKind.value === undefined
                    ? t(`useAutomationForm.kindUnknown`, { kind: form.condition })
                    : watchParamsProblem(watchKind.value, paramsOf(form.condition));
        }
    });

    // What "Check now" sends: only a complete source, never a guard, which runs here with a role's credentials.
    const watchSource = computed<WatchSource | undefined>(() => (conditionError.value === undefined ? sourceOf() : undefined));

    // The end date as an instant, NaN for blank or half-typed; refused once past, since the daemon would switch it off
    // on its next tick rather than arm it.
    const expiresAt = computed(() => instantOf(form.expiresAt));
    const expiresError = computed<string | undefined>(() => {
        if (!retireOffered.value || form.expiresAt === ``) {
            return undefined;
        }
        if (Number.isNaN(expiresAt.value)) {
            return t(`useAutomationForm.pickEndDate`);
        }
        return expiresAt.value <= Date.now() ? t(`useAutomationForm.endPassed`) : undefined;
    });

    const conversationError = computed<string | undefined>(() =>
        effectiveTarget.value === `conversation` && form.conversationId.trim() === `` ? t(`useAutomationForm.pickConversation`) : undefined,
    );
    const memberError = computed<string | undefined>(() =>
        effectiveTarget.value === `assistant` && form.member === `` ? t(`useAutomationForm.pickAssistant`) : undefined,
    );

    /* ---- the prompt follows the trigger ---- */

    // Only a live source has a starter; other triggers' payloads come from the sender, not a template.
    const starterPrompt = computed<string | undefined>(() => (form.kind === `listener` ? listenerSource.value.starterPrompt : undefined));
    const formPrompts = computed(
        () =>
            new Set<string>([
                ...sources.value.flatMap((source) => (source.starterPrompt === undefined ? [] : [source.starterPrompt])),
                ...templatePrompts.value,
            ]),
    );

    // Stamped together with the trigger; otherwise the assignment itself reads as a trigger change.
    let promptFor = triggerKey(form);

    // A starter follows the trigger only while it stays true; nothing validates the prompt itself.
    watch(
        () => triggerKey(form),
        (key) => {
            if (key === promptFor || (form.prompt !== `` && !formPrompts.value.has(form.prompt))) {
                return;
            }
            form.prompt = starterPrompt.value ?? ``;
            // A template's guard leaves with its prompt; a stale guard on another trigger silently blocks every firing.
            // One the owner typed is theirs, and stays.
            if (form.guard !== `` && templateGuards.value.has(form.guard)) {
                form.guard = ``;
                if (form.condition === `guard`) {
                    form.condition = `none`;
                }
            }
            promptFor = key;
        },
    );

    // True when the prompt is verbatim another source's starter (pre-existing or after a source change); offers a swap
    // instead of silently rewriting.
    const staleStarter = computed<AvailableSource | undefined>(() => {
        if (form.kind !== `listener` || form.prompt === starterPrompt.value) {
            return undefined;
        }
        return sources.value.find((source) => source.starterPrompt === form.prompt);
    });

    // Applies the current source's starter and re-stamps promptFor so it keeps following.
    const applyStarter = (): void => {
        form.prompt = starterPrompt.value ?? ``;
        promptFor = triggerKey(form);
    };

    /* ---- validation ---- */

    const touched = reactive(new Set<string>());
    const markTouched = (key: string): void => void touched.add(key);
    const touchAll = (): void => {
        for (const key of [`name`, `prompt`, `onceAt`, `origins`, `senders`, `condition`, `expiresAt`, `conversation`, `member`]) {
            touched.add(key);
        }
    };

    const nameError = computed<string | undefined>(() => {
        const trimmed = form.id.trim();
        if (trimmed.length === 0) {
            return t(`useAutomationForm.nameRequired`);
        }
        if (!NAME_RE.test(trimmed)) {
            return t(`useAutomationForm.nameFormat`);
        }
        return undefined;
    });
    const promptError = computed<string | undefined>(() => (form.prompt.trim() === `` ? t(`useAutomationForm.promptRequired`) : undefined));
    // Must match exactly what a browser sends in the Origin header: scheme + host, no path, since that's what the
    // daemon compares.
    const originsError = computed<string | undefined>(() => {
        if (!isVisitorChat.value) {
            return undefined;
        }
        if (originList.value.length === 0) {
            return t(`useAutomationForm.addSite`);
        }
        const bad = originList.value.find((origin) => !/^https?:\/\/[^/]+$/.test(origin));
        return bad === undefined ? undefined : t(`useAutomationForm.notAnOrigin`, { origin: bad });
    });

    // A rule naming nobody would be refused by the daemon's schema; said here so the refusal points at the row.
    const sendersError = computed<string | undefined>(() => {
        if (!sendersOffered.value || !form.senders) {
            return undefined;
        }
        const empty = form.senderRules.some((rule) => splitIds(rule.ids).length === 0 && splitIds(rule.groups).length === 0);
        return empty ? t(`useAutomationForm.emptyRule`) : undefined;
    });

    const valid = computed(
        () =>
            nameError.value === undefined &&
            promptError.value === undefined &&
            originsError.value === undefined &&
            sendersError.value === undefined &&
            onceError.value === undefined &&
            conditionError.value === undefined &&
            expiresError.value === undefined &&
            conversationError.value === undefined &&
            memberError.value === undefined &&
            (form.kind !== `schedule` || (cronPreview.value !== undefined && `runs` in cronPreview.value)),
    );

    /* ---- the two directions ---- */

    const reset = (): void => {
        original = undefined;
        loadedSetup = ``;
        ownModels.value = [];
        Object.assign(form, blankForm());
        Object.assign(schedule, defaultSchedule());
        touched.clear();
    };

    // The condition half of `load` and `loadTemplate`: a source, else a guard command, else none. Every kind's boxes
    // start from what the record says, so the condition shown is the one it names and nothing else is left over.
    const loadCondition = (from: Pick<Automation, `guard` | `source`>): void => {
        const source = from.source;
        form.guard = from.guard ?? ``;
        form.condition = source?.kind ?? (from.guard === undefined ? `none` : `guard`);
        if (source !== undefined && !isUrlSource(source)) {
            const { kind, ...params } = source;
            form.watchParams = { ...form.watchParams, [kind]: { ...params } };
        }
        if (source !== undefined && isUrlSource(source)) {
            form.pageUrl = source.url;
            form.pageSelect = source.select ?? ``;
        }
    };

    // The trigger half of `load` and `loadTemplate`: each kind's own fields into the form, the inverse of `triggerOf`.
    const loadTrigger = (trigger: Automation[`trigger`]): void => {
        form.kind = trigger.kind;
        if (trigger.kind === `schedule`) {
            Object.assign(schedule, parseCron(trigger.cron));
            form.afterSessions = trigger.afterSessions ?? 0;
            form.tz = trigger.tz ?? ``;
        }
        if (trigger.kind === `once`) {
            form.onceAt = localInputOf(trigger.at);
        }
        if (trigger.kind === `workspace`) {
            form.workspaceEvent = trigger.event;
            form.repo = trigger.repo ?? ``;
        }
        if (trigger.kind === `listener`) {
            form.provider = trigger.provider;
            form.eventType = trigger.eventType;
            form.mentioned = trigger.mentioned === true;
            form.maxDelayMinutes = trigger.maxDelayMinutes;
            form.channelId = trigger.channelId ?? ``;
            form.branch = trigger.branch ?? ``;
            // One per line, matching how the textarea presents and how they were typed.
            form.origins = (trigger.allowedOrigins ?? []).join(`\n`);
        }
    };

    // Prefills only the fields a template carries; everything else resets first, so picking twice can't accumulate
    // state, and a template switch replaces the condition with the new template's own (or none). `chore` is carried,
    // not inferred: a schedule trigger alone can't tell a dependency sweep from an external poll. A template's `note` is
    // its card's disclosure ("checks every 6 hours"), not what the automation watches for, so it is not carried.
    const loadTemplate = (template: AutomationTemplate): void => {
        reset();
        form.id = template.id;
        loadCondition(template);
        form.fireOn = template.fireOn ?? `pass`;
        form.stopAfterFirst = template.until === `first-fire`;
        Object.assign(form, targetDraftOf(template.target));
        form.holdForSeconds = template.holdForSeconds ?? 0;
        form.prompt = template.prompt;
        form.chore = template.chore === true;
        loadTrigger(template.trigger);
        // The template's prompt was written for the trigger it just set, so this isn't a trigger change.
        promptFor = triggerKey(form);
    };

    const words = (): FormWords => ({ form: { ...form, turnstileSecret: `` }, schedule: { ...schedule }, touched: [...touched] });
    // Over the form as it opened, so a box this version has gained since is there. The prompt came with its trigger.
    const restore = (kept: FormWords): void => {
        Object.assign(form, kept.form);
        Object.assign(schedule, kept.schedule);
        for (const key of kept.touched) {
            touched.add(key);
        }
        promptFor = triggerKey(form);
    };

    // Where its job runs, as the list said: on a rung, or on none (blank), maybe still on a list of its own from before
    // rungs. One that starts no agent is on none; switched to a new agent here, it starts where a new automation does.
    // Read after its trigger and target, which decide whether it starts one.
    const loadRung = (automation: Pick<Automation, `setup` | `models`>): void => {
        loadedSetup = automation.setup ?? ``;
        ownModels.value = automation.models ?? [];
        form.setup = automation.setup ?? (startsAgent.value ? `` : AUTOMATION_JOB_SETUP);
    };

    // Puts the user back in front of the form that produced this record, the inverse of `build`: a save that changes
    // nothing must round-trip identically.
    const load = (automation: AutomationSummary | Automation): void => {
        reset();
        // Without the rung it is on (automationWrites.ts withoutRung): `build` names one only when it was changed here.
        original = withoutRung(AutomationSchema.parse(automation));
        form.id = automation.id;
        loadCondition(automation);
        form.fireOn = automation.fireOn ?? `pass`;
        form.stopAfterFirst = automation.until === `first-fire`;
        form.expiresAt = automation.expiresAt === undefined ? `` : localInputOf(automation.expiresAt);
        Object.assign(form, targetDraftOf(automation.target));
        form.note = automation.note ?? ``;
        form.group = automation.group ?? ``;
        form.prompt = automation.prompt;
        form.actsAs = unwatchedPick(automation.actsAs) ?? ``;
        form.runAs = automation.runAs ?? ``;
        form.allowedTools = (automation.allowedTools ?? []).join(`, `);
        form.requireApproval = automation.requireApproval === true;
        form.safeguardFallback = automation.safeguardFallback === true;
        form.keepSeparate = automation.keepSeparate === true;
        loadSenders(automation.senders);
        form.holdForSeconds = automation.holdForSeconds ?? 0;
        form.chore = automation.chore === true;
        loadTrigger(automation.trigger);
        loadRung(automation);
        const webchat = automation.webchat;
        if (webchat !== undefined) {
            form.access = webchat.access ?? `public`;
            form.googleClientId = webchat.googleClientId ?? ``;
            form.antiBot = webchat.antiBot ?? `off`;
            form.turnstileSiteKey = webchat.turnstileSiteKey ?? ``;
            // A stored secret never comes back readable, so an empty box here means unchanged, not cleared.
            form.turnstileSecret = webchat.turnstileSecret ?? ``;
            form.answers = visitorAnswersOf(webchat);
            form.agentAfterSeconds = webchat.agentAfterSeconds ?? AGENT_AFTER_DEFAULT_SECONDS;
            form.greeting = webchat.greeting ?? ``;
            form.aiDisclosure = webchat.aiDisclosure !== false;
            form.aiDisclosureText = webchat.aiDisclosureText ?? ``;
            form.dailyMessageMax = webchat.dailyMessageMax === undefined ? `` : String(webchat.dailyMessageMax);
        }
        // This prompt is the owner's, stored with this trigger, so opening the editor isn't a trigger change either.
        promptFor = triggerKey(form);
    };

    const webchatOf = (): WebchatConfig => {
        const webchat: WebchatConfig = { ...original?.webchat, access: form.access };
        setOrDrop(webchat, `antiBot`, form.antiBot === `off` ? undefined : form.antiBot);
        setOrDrop(webchat, `googleClientId`, typed(form.googleClientId));
        setOrDrop(webchat, `turnstileSiteKey`, typed(form.turnstileSiteKey));
        // A stripped secret is an empty input meaning "unchanged". A supplied one replaces it.
        const secret = typed(form.turnstileSecret);
        if (secret !== undefined) {
            webchat.turnstileSecret = secret;
        }
        setOrDrop(webchat, `answeredBy`, form.answers === `agent` ? undefined : `person`);
        setOrDrop(webchat, `agentAfterSeconds`, form.answers === `either` ? form.agentAfterSeconds : undefined);
        setOrDrop(webchat, `greeting`, typed(form.greeting));
        setOrDrop(webchat, `aiDisclosure`, form.aiDisclosure ? undefined : false);
        setOrDrop(webchat, `aiDisclosureText`, typed(form.aiDisclosureText));
        setOrDrop(webchat, `dailyMessageMax`, dailyMessageMax.value);
        return webchat;
    };

    // The sender block read into the form; absent leaves the block off with its defaults, which `reset` already set.
    const loadSenders = (senders: Senders | undefined): void => {
        if (senders === undefined) {
            return;
        }
        form.senders = true;
        form.senderRules = senders.rules.map(ruleDraftOf);
        form.senderOthers = senders.others;
    };

    // Whether the wait it was given still holds: for messages that keep, and for the source and event it was stored with,
    // whatever the catalogue says of them now, so an edit elsewhere in the form never drops it.
    const waitHolds = (): boolean => {
        const stored = original?.trigger;
        return (
            mayWait(listenerSource.value, form.eventType) ||
            (stored?.kind === `listener` && stored.provider === form.provider && stored.eventType === form.eventType)
        );
    };

    // A listener trigger with only the filters actually typed; the Visitor chat's admission list lives on the trigger,
    // beside the provider it gates.
    const listenerTrigger = (): Automation["trigger"] => ({
        kind: `listener`,
        provider: form.provider,
        ...(form.eventType !== undefined ? { eventType: form.eventType } : {}),
        ...(form.eventType === `message` && form.mentioned ? { mentioned: true } : {}),
        ...(form.maxDelayMinutes !== undefined && waitHolds() ? { maxDelayMinutes: form.maxDelayMinutes } : {}),
        ...(form.channelId.trim() !== `` ? { channelId: form.channelId.trim() } : {}),
        ...(branchField.value !== undefined && form.branch.trim() !== `` ? { branch: form.branch.trim() } : {}),
        ...(isVisitorChat.value ? { allowedOrigins: originList.value } : {}),
    });

    // The trigger the form describes, one shape per kind; the inverse of what `load` read.
    const triggerOf = (): Automation["trigger"] => {
        switch (form.kind) {
            case `schedule`:
                return scheduleTrigger();
            case `once`:
                return { kind: `once`, at: onceAt.value };
            case `event`:
                // The form edits nothing of an event trigger: `dailyMax` and `signature` are set from the CLI or the
                // file and kept as they were, so an edit here never lifts a cap or unsigns a webhook.
                return original?.trigger.kind === `event` ? { ...original.trigger } : { kind: `event` };
            case `workspace`:
                return { kind: `workspace`, event: form.workspaceEvent, ...(form.repo.trim() !== `` ? { repo: form.repo.trim() } : {}) };
            case `listener`:
                return listenerTrigger();
        }
    };

    // The end date as stored. The box reads to the minute, so an untouched one keeps the exact instant it was loaded
    // with rather than the minute it rounds to: an agent's "in a week" is rarely on a minute.
    const expiresAtOf = (): number | undefined => {
        if (!retireOffered.value || form.expiresAt === `` || Number.isNaN(expiresAt.value)) {
            return undefined;
        }
        const stored = original?.expiresAt;
        return stored !== undefined && localInputOf(stored) === form.expiresAt ? stored : expiresAt.value;
    };

    // The watch half of `build`: one condition, when it fires, when it retires and what it sets off. Each is written
    // only where it says something, and dropped where the record started with one the form no longer names.
    const applyWatch = (automation: Automation): void => {
        setOrDrop(automation, `guard`, form.condition === `guard` ? typed(form.guard) : undefined);
        setOrDrop(automation, `source`, sourceOf());
        // A change needs a check to compare; without one the daemon refuses it, so it is not written.
        const checks = automation.guard !== undefined || automation.source !== undefined;
        setOrDrop(automation, `fireOn`, form.fireOn === `change` && checks ? `change` : undefined);
        setOrDrop(automation, `until`, retireOffered.value && form.stopAfterFirst ? `first-fire` : undefined);
        setOrDrop(automation, `expiresAt`, expiresAtOf());
        setOrDrop(automation, `target`, targetOf(effectiveTarget.value, form));
        setOrDrop(automation, `note`, typed(form.note));
        // The panel shelf it is filed on; blank files it by role instead (grouping.ts).
        setOrDrop(automation, `group`, typed(form.group));
    };

    // Record to upsert: keeps every opaque field from the loaded record, overwriting only what the editor exposes.
    // Enabled never changes as a side effect; the webhook token stays at the daemon's door, never here.
    const build = (): Automation => {
        // Starts from the stored record, so a newly added contract field survives until explicitly owned.
        const automation: Automation = {
            ...original,
            id: form.id.trim(),
            trigger: triggerOf(),
            prompt: form.prompt,
            enabled: original?.enabled ?? true,
        };
        applyWatch(automation);
        // A new agent runs on its job's rung, named only for a new automation or one whose rung was changed here: the
        // Jobs page may have moved it since this form opened, and the rung it was on then, sent back, would undo that.
        // Naming one leaves a list of its own models from before rungs behind; keeping its rung keeps that list, which
        // the sandbox moves onto a rung as it saves. One that starts no agent carries neither.
        const placed = startsAgent.value && form.setup !== `` && (original === undefined || form.setup !== loadedSetup);
        if (placed) {
            automation.setup = form.setup;
        }
        if (placed || !startsAgent.value) {
            delete automation.models;
            delete automation.account;
        }
        // Blank ⇒ absent ⇒ the owner's authority, limited only by the role.
        setOrDrop(automation, `runAs`, form.runAs || undefined);
        // Blank ⇒ absent ⇒ no outward accounts at all; the one field here whose default takes something away.
        setOrDrop(automation, `actsAs`, form.actsAs || undefined);
        // Empty ⇒ absent ⇒ whatever the role allows; a list here only narrows, never widens, the toolbox.
        const narrowed = splitIds(form.allowedTools);
        setOrDrop(automation, `allowedTools`, narrowed.length > 0 ? narrowed : undefined);
        setOrDrop(automation, `requireApproval`, form.requireApproval || undefined);
        setOrDrop(automation, `safeguardFallback`, form.safeguardFallback || undefined);
        setOrDrop(automation, `keepSeparate`, (startsAgent.value && form.keepSeparate) || undefined);
        // Written only where the source vouches for a sender and the block is on; switching it off, or moving the
        // trigger to a source that cannot identify anyone, drops the rules rather than saving a refusal.
        setOrDrop(
            automation,
            `senders`,
            sendersOffered.value && form.senders ? { rules: form.senderRules.map(ruleOf), others: form.senderOthers } : undefined,
        );
        setOrDrop(automation, `holdForSeconds`, form.holdForSeconds > 0 ? form.holdForSeconds : undefined);
        // A workspace trigger is a chore by definition; clock-based chores carry the stored form flag.
        setOrDrop(automation, `chore`, form.kind === `workspace` || form.chore || undefined);
        if (isVisitorChat.value) {
            automation.webchat = webchatOf();
            // A Visitor chat with no role gets VISITOR_CHAT_ROLE, written by the daemon on save if the workspace
            // lacks one yet. Only fills a blank: an owner's own choice of a stronger role stands.
            if (automation.actsAs === undefined) {
                automation.actsAs = VISITOR_CHAT_ROLE;
            }
        } else {
            delete automation.webchat;
        }
        return automation;
    };

    return {
        form,
        schedule,
        // derived
        isVisitorChat,
        listenerSource,
        branchField,
        sendersOffered,
        addSenderRule,
        removeSenderRule,
        liveSources,
        visibleSources,
        originList,
        effectiveCron,
        effectiveZone,
        // Re-exposed so the zone picker can label its blank option with what "follow the sandbox" currently means;
        // a blank that does not say which clock it stands for is the same silence this whole change is about.
        sandboxZone,
        cronPreview,
        dailyMessageMaxDefault: WEBCHAT_DAILY_MAX_DEFAULT,
        // the prompt's relationship to the trigger
        triggerKey: computed(() => triggerKey(form)),
        starterPrompt,
        staleStarter,
        applyStarter,
        // validation
        touched,
        markTouched,
        touchAll,
        nameError,
        promptError,
        originsError,
        sendersError,
        onceAt,
        onceError,
        // the check, its target, its retirement
        targetsOffered,
        targetKinds,
        effectiveTarget,
        startsAgent,
        ownModels,
        retireOffered,
        watchSource,
        watchKind,
        conditionError,
        expiresAt,
        expiresError,
        conversationError,
        memberError,
        valid,
        // directions
        reset,
        load,
        loadTemplate,
        build,
        words,
        restore,
    };
}

export type AutomationFormState = ReturnType<typeof useAutomationForm>;
