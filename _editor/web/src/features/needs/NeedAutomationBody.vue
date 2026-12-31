<!-- An automation need's own answer: what would be saved and switched on, said in plain words, then approved whole. -->
<script setup lang="ts">
import {
    type Automation,
    AUTOMATION_JOB_SETUP,
    BUILT_IN_WATCH_KINDS,
    isUrlSource,
    startsAgent,
    type Trigger,
    type WatchSource,
    watchSentence,
} from "@intentic/sandbox-contract/schemas/automations";
import { turnPins } from "@intentic/sandbox-contract/models/model-pins";
import { isPresetSetup, ladderPins, setupLadder, storedSetup } from "@intentic/sandbox-contract/models/model-setups";
import type { PresetSetup } from "@intentic/sandbox-contract/models/model-roles";
import type { AutomationNeed, Need } from "@intentic/sandbox-contract/schemas/needs";
import { shortModelLabel } from "@intentic/sandbox-contract/models/model-label";
import { Code, Icon, Notice, ui } from "@intentic/ui";
import { formatDateTime } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import { useAccount } from "../../client/auth/useAccount";
import { useAgents } from "../../models/fleet/useAgents";
import { modelLabelFor } from "../../models/providers/providerCatalog";
import ChatDecisionButton from "../../components/ChatDecisionButton.vue";
import { useNeedYes } from "./needAnswer";
import { roleLabel } from "../../models/sandbox/roles/builtInRoles";
import { readConnectedCatalogs, readLatestCatalogs, roleSources } from "../../models/providers/roleModel";
import { useSandboxSettings } from "../../models/sandbox/useSandboxSettings";

const t = useT();

const props = defineProps<{ need: Need; subject: AutomationNeed }>();

const { agentById } = useAgents();
const { user } = useAccount();
const automation = computed<Automation>(() => props.subject.automation);

// The cron shapes a proposed watch is made of (`automations propose --every`), in words; anything else is said as written.
// A step of minutes or hours means the same on every clock, so these name no zone.
const cronWords = (cron: string): string | undefined => {
    const hours = /^(\d{1,2}) \*\/(\d{1,2}) \* \* \*$/.exec(cron.trim());
    if (hours?.[1] !== undefined && hours[2] !== undefined) {
        return t(`needs.automation.trigger.everyHours`, { count: Number(hours[2]), minute: hours[1].padStart(2, `0`) });
    }
    const hourly = /^(\d{1,2}) \* \* \* \*$/.exec(cron.trim());
    if (hourly?.[1] !== undefined) {
        return t(`needs.automation.trigger.everyHour`, { minute: hourly[1].padStart(2, `0`) });
    }
    const minutes = /^\*\/(\d{1,2}) \* \* \* \*$/.exec(cron.trim());
    return minutes?.[1] === undefined ? undefined : t(`needs.automation.trigger.everyMinutes`, { count: Number(minutes[1]) });
};

// The trigger in words. No full cron reader lives in the app, so a schedule beyond the shapes above says its cron as
// written, with the clock it is read on when it names one; every other kind is a sentence.
const triggerWords = (trigger: Trigger): string => {
    switch (trigger.kind) {
        case `schedule`:
            return (
                cronWords(trigger.cron) ??
                (trigger.tz === undefined
                    ? t(`needs.automation.trigger.schedule`, { cron: trigger.cron })
                    : t(`needs.automation.trigger.scheduleIn`, { cron: trigger.cron, zone: trigger.tz }))
            );
        case `once`:
            return t(`needs.automation.trigger.once`, { at: formatDateTime(trigger.at) });
        case `event`:
            return t(`needs.automation.trigger.event`);
        case `listener`:
            return trigger.eventType === undefined
                ? t(`needs.automation.trigger.listener`, { source: trigger.provider })
                : t(`needs.automation.trigger.listenerEvent`, { source: trigger.provider, event: trigger.eventType });
        case `workspace`:
            if (trigger.event === `turn.settled`) {
                return t(`needs.automation.trigger.turnSettled`);
            }
            return trigger.event === `agent.landed`
                ? t(`needs.automation.trigger.agentLanded`)
                : t(`needs.automation.trigger.workspace`, { event: trigger.event });
    }
};

// What a ready-made source looks at, as the person approving it would say it: a page in the app's own words, any other
// kind in the words of its declaration, which came with the proposal (`watchKind`), or, from a daemon before kinds were
// contributed (2026-11-26), the record of the ones it checked itself.
const sourceWords = (source: WatchSource): string => {
    if (isUrlSource(source)) {
        return source.select === undefined
            ? t(`needs.automation.source.url`, { url: source.url })
            : t(`needs.automation.source.urlSelect`, { url: source.url, select: source.select });
    }
    return watchSentence(props.subject.watchKind ?? BUILT_IN_WATCH_KINDS.find((kind) => kind.id === source.kind), source);
};

// What a passing check sets off; where a new agent runs is its rung's (rungWords).
const thenWords = computed<string>(() => {
    const target = automation.value.target;
    if (target?.kind === `conversation`) {
        // Almost always the conversation asking, which is the one this card sits in.
        return target.conversationId === props.need.conversationId
            ? t(`needs.automation.conversationHere`)
            : t(`needs.automation.conversation`, { conversation: agentById(target.conversationId)?.title ?? target.conversationId });
    }
    if (target?.kind === `assistant`) {
        return target.member === user.value?.email ? t(`needs.automation.yourAssistant`) : t(`needs.automation.assistantOf`, { person: target.member });
    }
    return target?.kind === `notify` ? t(`needs.automation.notify`) : t(`needs.automation.agent`);
});

// (2026-12-20) Where a new agent it starts runs: its job's rung of the model ladder (Sandbox ▸ Agent ▸ Jobs), the one it
// names or, for a new automation naming none, Medium, by the rung's name and the model it tries first. A list of models
// sent instead is said as sent, since approving puts exactly those on a rung of their own. One that replaces an
// automation and names no rung stays where the Jobs page has it.
const { settings } = useSandboxSettings();
const PRESET_NAMES = {
    low: () => t(`sandbox.agentModels.presets.low`),
    medium: () => t(`sandbox.agentModels.presets.medium`),
    high: () => t(`sandbox.agentModels.presets.high`),
} as const satisfies Record<PresetSetup, () => string>;
const rungWords = (it: Automation): string | undefined => {
    if (!startsAgent(it)) {
        return undefined;
    }
    if (it.setup === undefined && it.models !== undefined && it.models.length > 0) {
        return t(`needs.automation.ownRung`, { models: it.models.map((pin) => shortModelLabel(modelLabelFor(pin.provider, pin.model))).join(`, `) });
    }
    if (it.setup === undefined && props.subject.replaces === true) {
        return t(`needs.automation.rungKept`);
    }
    const id = it.setup ?? AUTOMATION_JOB_SETUP;
    const stored = storedSetup({ modelSetups: settings.value?.modelSetups ?? [] }, id);
    const name = stored?.name ?? (isPresetSetup(id) ? PRESET_NAMES[id]() : id);
    const ladder = setupLadder({ modelSetups: settings.value?.modelSetups ?? [] }, id);
    if (ladder.kind === `preset`) {
        readConnectedCatalogs();
    } else {
        readLatestCatalogs(ladder.pins);
    }
    const [first] = turnPins(ladderPins(ladder, roleSources.value), roleSources.value);
    return first === undefined ? name : t(`needs.automation.rungFirst`, { rung: name, model: shortModelLabel(modelLabelFor(first.provider, first.model)) });
};

// Who its wakes act as, by name: the role cards live in the sandbox feature, which this one may not reach
// (editor-boundaries), so a card is its id. Said for every wake that starts an agent, since naming none is a choice too:
// an unwatched wake wears No accounts, and Full access is every account the sandbox holds, which is what the person
// approving this most needs to see. Nothing for a wake that continues a conversation or only notifies.
const runsAs = (it: Automation): string | undefined =>
    it.target === undefined || it.target.kind === `agent` ? roleLabel(it.actsAs, [], true) : undefined;

// Who may set off a listener, by the ids its source vouches for, and what everyone else gets: the line that says whether
// a stranger's mail can start an agent, which is the first thing to read before approving one.
const fromWords = (it: Automation): string | undefined => {
    if (it.senders === undefined) {
        return undefined;
    }
    const senders = it.senders.rules
        .flatMap((rule) => {
            const who = [...(rule.ids ?? []), ...(rule.groups ?? [])].join(`, `);
            return rule.actsAs === it.actsAs ? [who] : [`${who} (${roleLabel(rule.actsAs, [], true)})`];
        })
        .join(`; `);
    switch (it.senders.others) {
        case `ignore`:
            return t(`needs.automation.fromIgnore`, { senders });
        case `hold`:
            return t(`needs.automation.fromHold`, { senders });
        case `allow`:
            return t(`needs.automation.fromAllow`, { senders });
    }
};

const fromFact = (it: Automation): readonly { key: string; label: string; value: string }[] => {
    const from = fromWords(it);
    return from === undefined ? [] : [{ key: `from`, label: t(`needs.automation.from`), value: from }];
};

// A Visitor chat (2026-12-31): the sites that show it, who answers there, and what its agent may read, the three things
// that make a public chat safe to say yes to. The folders are named only where approving is what makes its role.
const chatFacts = (it: Automation): readonly { key: string; label: string; value: string }[] => {
    if (it.webchat === undefined || it.trigger.kind !== `listener`) {
        return [];
    }
    const { answeredBy, agentAfterSeconds } = it.webchat;
    const wait = agentAfterSeconds ?? 0;
    const answers =
        answeredBy !== `person`
            ? t(`needs.automation.visitorChat.agentAnswers`)
            : agentAfterSeconds === undefined
              ? t(`needs.automation.visitorChat.youAnswer`)
              : t(`needs.automation.visitorChat.youThenAgent`, {
                    wait:
                        wait % 60 === 0
                            ? t(`needs.automation.visitorChat.waitMinutes`, { count: wait / 60 })
                            : t(`needs.automation.visitorChat.waitSeconds`, { count: wait }),
                });
    const folders = props.subject.visitorFolders;
    return [
        { key: `sites`, label: t(`needs.automation.visitorChat.sites`), value: (it.trigger.allowedOrigins ?? []).join(`, `) },
        { key: `answers`, label: t(`needs.automation.visitorChat.answers`), value: answers },
        ...(folders === undefined ? [] : [{ key: `reads`, label: t(`needs.automation.visitorChat.visitorsRead`), value: folders.join(`, `) }]),
    ];
};

// Labelled facts, one per question a person asks before letting something run unattended; a fact with nothing to say is
// left out rather than drawn as "none".
const facts = computed<readonly { key: string; label: string; value: string; mono?: boolean }[]>(() => {
    const it = automation.value;
    const checks = it.guard !== undefined || it.source !== undefined;
    const ends =
        it.until === `first-fire` && it.expiresAt !== undefined
            ? t(`needs.automation.firstFireOrAt`, { date: formatDateTime(it.expiresAt) })
            : it.until === `first-fire`
              ? t(`needs.automation.firstFire`)
              : it.expiresAt === undefined
                ? undefined
                : t(`needs.automation.at`, { date: formatDateTime(it.expiresAt) });
    const role = runsAs(it);
    const rung = rungWords(it);
    return [
        { key: `name`, label: t(`needs.automation.name`), value: it.id, mono: true },
        ...(it.note === undefined ? [] : [{ key: `for`, label: t(`needs.automation.for`), value: it.note }]),
        { key: `when`, label: t(`needs.automation.when`), value: triggerWords(it.trigger) },
        ...(it.trigger.kind === `listener` && it.trigger.maxDelayMinutes !== undefined
            ? [{ key: `reacts`, label: t(`needs.automation.reacts`), value: t(`needs.automation.reactsWithin`, { count: it.trigger.maxDelayMinutes }) }]
            : []),
        ...chatFacts(it),
        ...fromFact(it),
        {
            key: `if`,
            label: t(`needs.automation.if`),
            value:
                it.source !== undefined
                    ? sourceWords(it.source)
                    : it.guard !== undefined
                      ? t(`needs.automation.guard`)
                      : t(`needs.automation.noCheck`),
        },
        ...(checks
            ? [
                  {
                      key: `fires`,
                      label: t(`needs.automation.fires`),
                      value:
                          it.fireOn === `change`
                              ? t(`needs.automation.onChange`)
                              : it.until === `first-fire`
                                ? t(`needs.automation.firstPass`)
                                : t(`needs.automation.everyPass`),
                  },
              ]
            : []),
        ...(ends === undefined ? [] : [{ key: `ends`, label: t(`needs.automation.ends`), value: ends }]),
        { key: `then`, label: t(`needs.automation.then`), value: thenWords.value },
        ...(rung === undefined ? [] : [{ key: `rung`, label: t(`needs.automation.runsOn`), value: rung }]),
        ...(role === undefined ? [] : [{ key: `role`, label: t(`needs.automation.runsAs`), value: role }]),
        ...(it.keepSeparate === true && startsAgent(it) ? [{ key: `work`, label: t(`needs.automation.work`), value: t(`needs.automation.workSeparate`) }] : []),
        ...(it.requireApproval === true ? [{ key: `approval`, label: t(`needs.automation.approval`), value: t(`needs.automation.heldForYou`) }] : []),
    ];
});

// A prompt is read in full only on request once it is long; the clamp keeps the card a card.
const PROMPT_FOLD_CHARS = 280;
const promptLong = computed(() => automation.value.prompt.length > PROMPT_FOLD_CHARS || automation.value.prompt.split(`\n`).length > 4);
const promptOpen = ref(false);

// What its check saw the moment it was proposed: the watch working, rather than a promise that it would. One that
// already passes and fires on every pass would fire at its first check, which is worth saying before the yes.
const firstCheck = computed(() => props.subject.firstCheck);
const firesAtOnce = computed(() => firstCheck.value?.pass === true && automation.value.fireOn !== `change`);

// The need's answer, wherever it is drawn (needAnswer.ts).
const { busy, notice, yes } = useNeedYes(() => props.need);
</script>

<template>
    <div class="chat-card-body flex flex-col gap-2">
        <p v-if="subject.replaces" class="flex items-start gap-1.5 text-2xs text-warning">
            <Icon name="exclamation-triangle" class="shrink-0" />{{ t(`needs.automation.replaces`, { id: automation.id }) }}
        </p>

        <!-- Labels in one column so the values line up, the way a failure's facts are laid out. -->
        <dl class="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs">
            <template v-for="fact in facts" :key="fact.key">
                <dt class="text-subtle">{{ fact.label }}</dt>
                <dd class="min-w-0 break-words text-content/85" :class="{ 'font-mono text-2xs leading-5': fact.mono }">{{ fact.value }}</dd>
            </template>
        </dl>

        <!-- A guard is a command that runs with the role's credentials: shown whole, since that is what is approved. -->
        <Code v-if="automation.guard" :code="automation.guard" lang="bash" wrap :scroll-lines="6" />

        <div v-if="firstCheck" class="flex flex-col gap-1">
            <span class="flex items-center gap-1.5 text-2xs" :class="firstCheck.pass ? `text-success` : `text-muted`">
                <Icon :name="firstCheck.pass ? `check-circle` : `clock`" />{{
                    firstCheck.pass
                        ? t(`needs.automation.todaySees`, { when: formatDateTime(firstCheck.at) })
                        : t(`needs.automation.todayWaiting`, { when: formatDateTime(firstCheck.at) })
                }}
            </span>
            <pre class="chat-inset max-h-32 overflow-auto px-2.5 py-1.5 font-mono text-2xs break-words whitespace-pre-wrap select-text">{{
                firstCheck.saw
            }}</pre>
            <span v-if="firesAtOnce" class="text-2xs text-subtle">{{ t(`needs.automation.firesAtOnce`) }}</span>
        </div>

        <div class="flex flex-col gap-0.5">
            <span class="text-2xs text-subtle">{{ t(`needs.automation.prompt`) }}</span>
            <p class="text-xs break-words whitespace-pre-wrap text-content/85" :class="{ 'line-clamp-4': promptLong && !promptOpen }">
                {{ automation.prompt }}
            </p>
            <button
                v-if="promptLong"
                type="button"
                :class="ui.textButton({ tone: `quiet`, size: `xs` }, `self-start`)"
                @click="promptOpen = !promptOpen"
            >
                {{ promptOpen ? t(`needs.automation.hidePrompt`) : t(`needs.automation.showPrompt`) }}
            </button>
        </div>

        <template v-if="need.status === `open`">
            <span class="text-2xs text-subtle">{{ t(`needs.automation.approveHint`) }}</span>
            <div class="flex flex-wrap items-center gap-2">
                <ChatDecisionButton tone="primary" icon="check" :disabled="busy" @click="yes()">{{
                    t(`needs.automation.approve`)
                }}</ChatDecisionButton>
                <slot name="decline" />
            </div>
        </template>
        <Notice v-if="notice" :of="notice" />
    </div>
</template>
