import type {
    Automation,
    AutomationSummary,
    AutomationTarget,
    AutomationTemplate,
    FireOn,
    SenderRule,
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
    BUILT_IN_WATCH_KINDS,
    isUrlSource,
    WEBCHAT_DAILY_MAX_DEFAULT,
    watchParamsProblem,
} from "@intentic/sandbox-contract/schemas/automations";
import { unwatchedPick, VISITOR_CHAT_ROLE } from "@intentic/sandbox-contract/schemas/roles";
import { asZone, type Zone } from "@intentic/sandbox-contract/time";
import { computed, type ComputedRef, reactive, shallowRef, watch } from "vue";
import { type AvailableSource, listenerSourceOf } from "./catalog";
import { withoutRung } from "./properties/automationWrites";
import { cronOf, defaultSchedule, instantOf, localInputOf, parseCron, previewOf } from "./cronSchedule";
import { t } from "./i18n";

// Shared create/edit form: `load` and `build` round-trip, omitting fields at their defaults.

const NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/;

export type TriggerKind = `schedule` | `once` | `event` | `listener` | `workspace`;

// What decides, without a model, whether a fire goes ahead: nothing, the owner's own command, a page, or a watch kind an
// extension declares, by its id. One choice, since the daemon refuses a guard beside a source.
export type ConditionKind = `none` | `guard` | `url` | string;
// What a passing check sets off; `agent` is what every automation did before it had a choice.
export type TargetKind = AutomationTarget[`kind`];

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

// One row of who may talk to a listener, as typed: ids and groups as comma-separated text split only at save, like
// `allowedTools`; a blank `actsAs` is no role, the full toolbox reaching no account, exactly as the automation's own.
export interface SenderRuleDraft {
    label: string;
    ids: string;
    groups: string;
    actsAs: string;
    runAs: string;
    requireApproval: boolean;
}

// A text answer a blank draft takes off the automation rather than storing empty.
const setOrDrop = (automation: Automation, key: `runAs` | `actsAs`, value: string): void => {
    if (value === ``) {
        delete automation[key];
    } else {
        automation[key] = value;
    }
};

const emptySenderRule = (): SenderRuleDraft => ({ label: ``, ids: ``, groups: ``, actsAs: ``, runAs: ``, requireApproval: false });

// Comma- or newline-separated ids as a list; the same split `allowedTools` uses. Exported so the picker that adds a
// person to a rule reads the row exactly as the save will.
export const splitIds = (typed: string): string[] =>
    typed
        .split(/[\n,]/)
        .map((id) => id.trim())
        .filter((id) => id !== ``);

const ruleDraftOf = (rule: SenderRule): SenderRuleDraft => ({
    label: rule.label ?? ``,
    ids: (rule.ids ?? []).join(`, `),
    groups: (rule.groups ?? []).join(`, `),
    actsAs: unwatchedPick(rule.actsAs) ?? ``,
    runAs: rule.runAs ?? ``,
    requireApproval: rule.requireApproval === true,
});

// The stored rule: every blank field absent rather than empty, so an unchanged edit round-trips to the same record.
const ruleOf = (draft: SenderRuleDraft): SenderRule => {
    const ids = splitIds(draft.ids);
    const groups = splitIds(draft.groups);
    return {
        ...(draft.label.trim() !== `` ? { label: draft.label.trim() } : {}),
        ...(ids.length > 0 ? { ids } : {}),
        ...(groups.length > 0 ? { groups } : {}),
        ...(draft.actsAs !== `` ? { actsAs: draft.actsAs } : {}),
        ...(draft.runAs !== `` ? { runAs: draft.runAs } : {}),
        ...(draft.requireApproval ? { requireApproval: true } : {}),
    };
};

// What a prompt was written for: kind, plus source for a listener since payload shape differs per source (Discord's
// mentioned+channelId vs CI's branch/sha/failedJobs). Exported for the create dialog's template comparison.
export const triggerKey = (trigger: { readonly kind: TriggerKind; readonly provider?: string }): string =>
    trigger.kind === `listener` ? `listener:${trigger.provider}` : trigger.kind;

// The form's own text (starters and templates) now comes from the daemon's catalogue, so it's computed per call rather
// than a module constant; a just-installed pack's template must count as form-owned text too.
// `sandboxZone` is the clock a schedule with no override of its own runs on. Passed in rather than read from
// `Intl.DateTimeFormat()` here: the browser's zone is the reader's, and the reader is not necessarily where the
// sandbox's chores are meant to happen.
// The optional one-line texts the form holds as a box: absent reads as blank, and blank saves as absent, trimmed. `group`
// is the panel shelf it is filed on, and blank files it by role instead (grouping.ts).
const boxOf = (text: string | undefined): string => text ?? ``;
const putLine = (automation: Automation, key: `note` | `group`, box: string): void => {
    const line = box.trim();
    if (line === ``) {
        delete automation[key];
    } else {
        automation[key] = line;
    }
};

export function useAutomationForm(
    sources: ComputedRef<readonly AvailableSource[]>,
    templates: ComputedRef<readonly AutomationTemplate[]>,
    sandboxZone: ComputedRef<Zone>,
    // The watch kinds extensions declare here (catalog.ts `useWatchKinds`); the ones an older daemon checked itself when absent.
    watchKinds: ComputedRef<readonly WatchKind[]> = computed(() => BUILT_IN_WATCH_KINDS),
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
    const form = reactive({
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
        target: `agent` as TargetKind,
        conversationId: ``,
        // An extension's own target (`kind: extension`): set only by that extension, kept as loaded, never offered.
        extension: ``,
        handler: ``,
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
        greeting: ``,
        aiDisclosure: true,
        aiDisclosureText: ``,
        // Blank ⇒ daemon's WEBCHAT_DAILY_MAX_DEFAULT; held as a string so an empty box differs from a typed 0.
        dailyMessageMax: ``,
        // Round-tripped, not re-derived: a clock-based chore looks identical to an external poll trigger-wise.
        chore: false,
    });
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
        const typed = Number(form.dailyMessageMax.trim());
        return form.dailyMessageMax.trim() !== `` && Number.isInteger(typed) && typed > 0 ? typed : undefined;
    });

    const originList = computed(() =>
        form.origins
            .split(/[\n,]/)
            .map((origin) => origin.trim().replace(/\/$/, ``))
            .filter((origin) => origin !== ``),
    );

    const effectiveCron = computed(() => cronOf(schedule));
    // Schedule trigger's two halves (clock, bar) read into the form and written back by one function each way.
    const loadSchedule = (trigger: { readonly cron: string; readonly afterSessions?: number; readonly tz?: string }): void => {
        Object.assign(schedule, parseCron(trigger.cron));
        form.afterSessions = trigger.afterSessions ?? 0;
        form.tz = trigger.tz ?? ``;
    };
    const scheduleTrigger = (): Automation[`trigger`] => ({
        kind: `schedule`,
        cron: effectiveCron.value as string,
        ...(form.afterSessions > 0 ? { afterSessions: form.afterSessions } : {}),
        // Absent rather than the resolved zone spelled out: storing the sandbox's own answer would freeze it, and
        // moving the setting afterwards would then leave every schedule behind on the old clock.
        ...(asZone(form.tz) === undefined ? {} : { tz: asZone(form.tz) as Zone }),
    });

    /** The clock this form's times are actually on: its own override, else the sandbox's. Never the browser's. */
    const effectiveZone = computed<Zone>(() => asZone(form.tz) ?? sandboxZone.value);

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

    // A listener answers whoever wrote, so it only ever starts an agent: the daemon refuses any other target there.
    const targetsOffered = computed(() => form.kind !== `listener`);
    const effectiveTarget = computed<TargetKind>(() => (targetsOffered.value ? form.target : `agent`));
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
        touched.add(`name`);
        touched.add(`prompt`);
        touched.add(`origins`);
        touched.add(`senders`);
        touched.add(`condition`);
        touched.add(`expiresAt`);
        touched.add(`conversation`);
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
            (form.kind !== `schedule` || (cronPreview.value !== undefined && `runs` in cronPreview.value)),
    );

    /* ---- the two directions ---- */

    const reset = (): void => {
        original = undefined;
        loadedSetup = ``;
        ownModels.value = [];
        Object.assign(form, {
            kind: `schedule`,
            id: ``,
            condition: `none`,
            guard: ``,
            watchParams: {},
            pageUrl: ``,
            pageSelect: ``,
            fireOn: `pass`,
            stopAfterFirst: false,
            expiresAt: ``,
            target: `agent`,
            conversationId: ``,
            extension: ``,
            handler: ``,
            note: ``,
            group: ``,
            prompt: ``,
            setup: AUTOMATION_JOB_SETUP,
            actsAs: ``,
            runAs: ``,
            allowedTools: ``,
            requireApproval: false,
            senders: false,
            senderRules: [],
            senderOthers: `ignore`,
            holdForSeconds: 0,
            afterSessions: 0,
            onceAt: ``,
            provider: `discord`,
            channelId: ``,
            eventType: undefined,
            mentioned: false,
            branch: ``,
            workspaceEvent: `turn.settled`,
            repo: ``,
            origins: ``,
            access: `public`,
            googleClientId: ``,
            antiBot: `pow`,
            turnstileSiteKey: ``,
            turnstileSecret: ``,
            greeting: ``,
            aiDisclosure: true,
            aiDisclosureText: ``,
            dailyMessageMax: ``,
            chore: false,
        });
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

    // What a passing check sets off, the inverse of `targetOf`; absent is a new agent.
    const loadTarget = (target: AutomationTarget | undefined): void => {
        form.target = target?.kind ?? `agent`;
        form.conversationId = target?.kind === `conversation` ? target.conversationId : ``;
        form.extension = target?.kind === `extension` ? target.extension : ``;
        form.handler = target?.kind === `extension` ? target.handler : ``;
    };

    // Prefills only the fields a template carries; everything else resets first, so picking twice can't accumulate
    // state, and a template switch replaces the condition with the new template's own (or none). `chore` is carried,
    // not inferred: a schedule trigger alone can't tell a dependency sweep from an external poll. A template's `note` is
    // its card's disclosure ("checks every 6 hours"), not what the automation watches for, so it is not carried.
    const loadTemplate = (template: AutomationTemplate): void => {
        reset();
        form.kind = template.trigger.kind;
        form.id = template.id;
        loadCondition(template);
        form.fireOn = template.fireOn ?? `pass`;
        form.stopAfterFirst = template.until === `first-fire`;
        loadTarget(template.target);
        form.holdForSeconds = template.holdForSeconds ?? 0;
        form.prompt = template.prompt;
        form.chore = template.chore === true;
        if (template.trigger.kind === `schedule`) {
            loadSchedule(template.trigger);
        }
        if (template.trigger.kind === `once`) {
            form.onceAt = localInputOf(template.trigger.at);
        }
        if (template.trigger.kind === `listener`) {
            form.provider = template.trigger.provider;
            form.eventType = template.trigger.eventType;
            form.mentioned = template.trigger.mentioned === true;
        }
        if (template.trigger.kind === `workspace`) {
            form.workspaceEvent = template.trigger.event;
        }
        // The template's prompt was written for the trigger it just set, so this isn't a trigger change.
        promptFor = triggerKey(form);
    };

    // The trigger half of `load`: each kind's own fields into the form, the inverse of `triggerOf`. Its own function
    // rather than a run of ifs inside `load`, which has the whole record to read besides this.
    const loadTrigger = (trigger: Automation[`trigger`]): void => {
        if (trigger.kind === `schedule`) {
            loadSchedule(trigger);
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
            form.channelId = trigger.channelId ?? ``;
            form.branch = trigger.branch ?? ``;
            // One per line, matching how the textarea presents and how they were typed.
            form.origins = (trigger.allowedOrigins ?? []).join(`\n`);
        }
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
        const trigger = automation.trigger;
        form.kind = trigger.kind;
        form.id = automation.id;
        loadCondition(automation);
        form.fireOn = automation.fireOn ?? `pass`;
        form.stopAfterFirst = automation.until === `first-fire`;
        form.expiresAt = automation.expiresAt === undefined ? `` : localInputOf(automation.expiresAt);
        loadTarget(automation.target);
        form.note = boxOf(automation.note);
        form.group = boxOf(automation.group);
        form.prompt = automation.prompt;
        form.actsAs = unwatchedPick(automation.actsAs) ?? ``;
        form.runAs = automation.runAs ?? ``;
        form.allowedTools = (automation.allowedTools ?? []).join(`, `);
        form.requireApproval = automation.requireApproval === true;
        form.safeguardFallback = automation.safeguardFallback === true;
        loadSenders(automation.senders);
        form.holdForSeconds = automation.holdForSeconds ?? 0;
        form.chore = automation.chore === true;
        loadTrigger(trigger);
        loadRung(automation);
        const webchat = automation.webchat;
        if (webchat !== undefined) {
            form.access = webchat.access ?? `public`;
            form.googleClientId = webchat.googleClientId ?? ``;
            form.antiBot = webchat.antiBot ?? `off`;
            form.turnstileSiteKey = webchat.turnstileSiteKey ?? ``;
            // A stored secret never comes back readable, so an empty box here means unchanged, not cleared.
            form.turnstileSecret = webchat.turnstileSecret ?? ``;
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
        if (form.antiBot === `off`) {
            delete webchat.antiBot;
        } else {
            webchat.antiBot = form.antiBot;
        }
        if (form.googleClientId.trim() === ``) {
            delete webchat.googleClientId;
        } else {
            webchat.googleClientId = form.googleClientId.trim();
        }
        if (form.turnstileSiteKey.trim() === ``) {
            delete webchat.turnstileSiteKey;
        } else {
            webchat.turnstileSiteKey = form.turnstileSiteKey.trim();
        }
        // A stripped secret is an empty input meaning "unchanged". A supplied one replaces it.
        if (form.turnstileSecret.trim() !== ``) {
            webchat.turnstileSecret = form.turnstileSecret.trim();
        }
        if (form.greeting.trim() === ``) {
            delete webchat.greeting;
        } else {
            webchat.greeting = form.greeting.trim();
        }
        if (form.aiDisclosure) {delete webchat.aiDisclosure;}
        else {webchat.aiDisclosure = false;}
        if (form.aiDisclosureText.trim() === ``) {delete webchat.aiDisclosureText;}
        else {webchat.aiDisclosureText = form.aiDisclosureText.trim();}
        if (dailyMessageMax.value === undefined) {
            delete webchat.dailyMessageMax;
        } else {
            webchat.dailyMessageMax = dailyMessageMax.value;
        }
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

    // A listener trigger with only the filters actually typed; the Visitor chat's admission list lives on the trigger,
    // beside the provider it gates.
    const listenerTrigger = (): Automation["trigger"] => ({
        kind: `listener`,
        provider: form.provider,
        ...(form.eventType !== undefined ? { eventType: form.eventType } : {}),
        ...(form.eventType === `message` && form.mentioned ? { mentioned: true } : {}),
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
                return { kind: `once`, at: instantOf(form.onceAt) };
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

    // What a passing check sets off, as stored: absent for a new agent, the default and a listener's only choice.
    const targetOf = (): AutomationTarget | undefined => {
        switch (effectiveTarget.value) {
            case `agent`:
                return undefined;
            case `conversation`:
                return { kind: `conversation`, conversationId: form.conversationId.trim() };
            case `notify`:
                return { kind: `notify` };
            // Kept as loaded: only the extension itself points an automation at its code (the daemon refuses anyone else).
            case `extension`:
                return { kind: `extension`, extension: form.extension, handler: form.handler };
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
        delete automation.guard;
        delete automation.source;
        if (form.condition === `guard` && form.guard.trim() !== ``) {
            automation.guard = form.guard.trim();
        }
        const source = sourceOf();
        if (source !== undefined) {
            automation.source = source;
        }
        // A change needs a check to compare; without one the daemon refuses it, so it is not written.
        if (form.fireOn === `change` && (automation.guard !== undefined || automation.source !== undefined)) {
            automation.fireOn = `change`;
        } else {
            delete automation.fireOn;
        }
        if (retireOffered.value && form.stopAfterFirst) {
            automation.until = `first-fire`;
        } else {
            delete automation.until;
        }
        const ends = expiresAtOf();
        if (ends === undefined) {
            delete automation.expiresAt;
        } else {
            automation.expiresAt = ends;
        }
        const target = targetOf();
        if (target === undefined) {
            delete automation.target;
        } else {
            automation.target = target;
        }
        putLine(automation, `note`, form.note);
        putLine(automation, `group`, form.group);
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
        if (startsAgent.value && form.setup !== `` && (original === undefined || form.setup !== loadedSetup)) {
            automation.setup = form.setup;
            delete automation.models;
            delete automation.account;
        } else if (!startsAgent.value) {
            delete automation.models;
            delete automation.account;
        }
        // Blank ⇒ absent ⇒ the owner's authority, limited only by the role.
        setOrDrop(automation, `runAs`, form.runAs);
        // Blank ⇒ absent ⇒ no outward accounts at all; the one field here whose default takes something away.
        setOrDrop(automation, `actsAs`, form.actsAs);
        // Empty ⇒ absent ⇒ whatever the role allows; a list here only narrows, never widens, the toolbox.
        const narrowed = form.allowedTools
            .split(`,`)
            .map((name) => name.trim())
            .filter((name) => name !== ``);
        if (narrowed.length > 0) {
            automation.allowedTools = narrowed;
        } else {
            delete automation.allowedTools;
        }
        if (form.requireApproval) {
            automation.requireApproval = true;
        } else {
            delete automation.requireApproval;
        }
        if (form.safeguardFallback) {
            automation.safeguardFallback = true;
        } else {
            delete automation.safeguardFallback;
        }
        // Written only where the source vouches for a sender and the block is on; switching it off, or moving the
        // trigger to a source that cannot identify anyone, drops the rules rather than saving a refusal.
        if (sendersOffered.value && form.senders) {
            automation.senders = { rules: form.senderRules.map(ruleOf), others: form.senderOthers };
        } else {
            delete automation.senders;
        }
        if (form.holdForSeconds > 0) {
            automation.holdForSeconds = form.holdForSeconds;
        } else {
            delete automation.holdForSeconds;
        }
        // A workspace trigger is a chore by definition; clock-based chores carry the stored form flag.
        if (form.kind === `workspace` || form.chore) {
            automation.chore = true;
        } else {
            delete automation.chore;
        }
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
        valid,
        // directions
        reset,
        load,
        loadTemplate,
        build,
    };
}

export type AutomationFormState = ReturnType<typeof useAutomationForm>;
