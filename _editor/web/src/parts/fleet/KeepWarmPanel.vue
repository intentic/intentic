<script setup lang="ts">
import { Button, Icon, type IconName } from "@intentic/ui";
import type { KeepWarmEnd } from "@intentic/sandbox-contract/schemas/keep-warm";
import { useNow } from "@intentic/ui/async";
import { formatClock, formatElapsed } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import { useOperation } from "../../workbench/operations/operations";
import { agentWork } from "../../models/fleet/agentActions";
import { turnInFlight } from "../../models/agent-status/agentStatus-standing";
import { type CacheStanding, keptWarm, type WarmChoice, warmChoices, warmOffer } from "../../models/fleet/promptCache";
import { useAgents } from "../../models/fleet/useAgents";
import KeepWarmBand from "./KeepWarmBand.vue";
import KeepWarmExplainer from "./KeepWarmExplainer.vue";

// One line saying until when, the band that draws it, and a button per length. Priced in refreshes before the press,
// since every refresh spends the account's own allowance; what a refresh is and what ends a hold early is the (i)'s.

const t = useT();

const props = defineProps<{ agent: CacheStanding & { readonly id: string } }>();
const emit = defineEmits<{ done: [] }>();

const { setKeepWarm } = useAgents();
const now = useNow(() => true);

const cache = computed(() => props.agent.promptCache);
const kept = computed(() => keptWarm(props.agent));
// A hold that stopped before its time; one that ran its course has nothing to say.
const stopped = computed(() => {
    const ended = props.agent.keepWarm?.ended;
    return ended === undefined || ended.reason === `elapsed` ? undefined : { at: ended.at, reason: ended.reason, detail: ended.detail };
});
const offered = computed(() => warmOffer(props.agent, now.value));
const choices = computed(() => (cache.value === undefined || !offered.value ? [] : warmChoices(cache.value, now.value)));
const expiresAt = computed(() => (cache.value === undefined ? 0 : cache.value.at + cache.value.ttlMs));

// What ended it, by the glyph the (i) draws the same thing with.
const REASON_GLYPHS: Record<Exclude<KeepWarmEnd, `elapsed`>, IconName> = {
    allowance: `usage`,
    changed: `pencil`,
    cold: `moon`,
    failed: `exclamation-circle`,
};

// The choice being looked at, by its hours: its instant moves with the clock, and a choice can be cut away under it.
const aimedHours = ref<number>();
const aimed = computed(() => choices.value.find((choice) => choice.hours === aimedHours.value));
const aimByKeyboard = (event: FocusEvent, choice: WarmChoice): void => {
    if ((event.target as HTMLElement).matches(`:focus-visible`)) {
        aimedHours.value = choice.hours;
    }
};

// A sentence with its time taken out, wherever the language puts it, so the template can set the time larger.
const HOLE = `\u0000`;
const around = (sentence: string, time: string): { before: string; time: string; after: string } => {
    const [before = ``, after = ``] = sentence.split(HOLE);
    return { before, time, after };
};

// The panel's one line, in the grammar of the mark that opened it. A choice being looked at reads as if it were pressed.
const line = computed(() => {
    const until = aimed.value?.until ?? kept.value?.until;
    if (until !== undefined) {
        return around(t(`agents.promptCache.warmUntil`, { time: HOLE }), formatClock(until));
    }
    if (offered.value) {
        return around(t(`agents.promptCache.coldFor`, { time: HOLE }), formatElapsed((expiresAt.value - now.value) / 1000));
    }
    return stopped.value === undefined ? undefined : around(t(`agents.promptCache.coldSince`, { time: HOLE }), formatClock(stopped.value.at));
});

// Why nothing can be offered, most specific first; undefined when a hold can be armed or is already running, and for one
// that stopped early, whose own reason says it.
const unavailable = computed((): { icon: `sun` | `moon`; text: string } | undefined => {
    if (line.value !== undefined) {
        return undefined;
    }
    const current = cache.value;
    if (turnInFlight(props.agent)) {
        return { icon: `sun`, text: t(`agents.keepWarm.turnRunning`) };
    }
    if (current === undefined) {
        return { icon: `moon`, text: t(`agents.keepWarm.noCache`) };
    }
    if (current.keepableUntil === undefined) {
        return { icon: `moon`, text: t(`agents.keepWarm.notKeepable`) };
    }
    if (current.rollsAt !== undefined && current.rollsAt <= now.value) {
        return { icon: `moon`, text: t(`agents.keepWarm.dateChanged`) };
    }
    return { icon: `moon`, text: t(`agents.promptCache.cacheCold`) };
});

// The press is the card's, in the ledger, not this popover's: one shut before the daemon answers leaves its refusal
// for the popover opened again, or says it as a receipt, where it used to go with the popover.
const hold = useOperation(() => `${agentWork(props.agent.id)}/keep-warm`);
const busy = hold.busy;
// The daemon's own sentence: it names the one thing that stood in the way.
const refusal = computed(() => hold.failure.value?.detail ?? hold.failure.value?.title);
const choose = async (until: number | null): Promise<void> => {
    const id = props.agent.id;
    const outcome = await hold.run({
        what: until === null ? t(`agents.keepWarm.stopping`) : t(`agents.keepWarm.arming`),
        // Not the time asked for: the daemon shortens it to what it can keep, and the card wears the real one.
        done: () => (until === null ? t(`agents.keepWarm.stopped`) : undefined),
        failed: until === null ? t(`agents.keepWarm.couldntStop`) : t(`agents.keepWarm.couldntKeep`),
        task: () => setKeepWarm(id, until),
    });
    if (outcome?.state === `done`) {
        emit(`done`);
    }
};
</script>

<template>
    <div class="flex flex-col gap-3 text-xs">
        <div class="flex min-h-7 items-center gap-3">
            <p v-if="line !== undefined" class="m-0 min-w-0 flex-1 text-muted" data-warm-line>
                <Icon v-if="kept === undefined && !offered" name="moon" class="mr-1.5 text-warning" />{{ line.before
                }}<span class="whitespace-nowrap text-xl font-medium tabular-nums" :class="aimed === undefined ? `text-content` : `text-link`">{{
                    line.time
                }}</span
                >{{ line.after }}
            </p>
            <p v-else-if="unavailable !== undefined" class="m-0 flex min-w-0 flex-1 items-baseline gap-2 text-content">
                <Icon :name="unavailable.icon" class="shrink-0" :class="unavailable.icon === `sun` ? `text-link` : `text-subtle`" />
                <span>{{ unavailable.text }}</span>
            </p>
            <KeepWarmExplainer v-if="cache !== undefined" :ttl-ms="cache.ttlMs" :tokens="agent.contextTokens" />
            <Button
                v-if="kept !== undefined"
                size="small"
                tier="boring"
                :disabled="busy"
                :aria-label="t(`agents.keepWarm.stop`)"
                @click="choose(null)"
                >{{ t(`ui.action.stop`) }}</Button
            >
        </div>
        <p v-if="kept === undefined && stopped !== undefined" class="m-0 flex items-baseline gap-2">
            <Icon :name="REASON_GLYPHS[stopped.reason]" class="shrink-0 text-warning" />
            <span class="min-w-0 text-content"
                >{{ t(`agents.promptCache.endedShort.${stopped.reason}`)
                }}<span v-if="stopped.detail !== undefined" class="ml-1.5 text-subtle">{{ stopped.detail }}</span></span
            >
        </p>
        <div v-if="cache !== undefined && choices.length > 0" class="flex flex-col gap-2" @pointerleave="aimedHours = undefined">
            <KeepWarmBand
                :choices="choices"
                :cache="cache"
                :now="now"
                :until="kept?.until ?? expiresAt"
                :held="kept !== undefined"
                :aimed="aimed"
                @aim="aimedHours = $event.hours"
                @pick="busy || choose($event.until)"
            />
            <div class="grid auto-cols-fr grid-flow-col gap-1.5">
                <!-- Keyed by its hours: its instant moves every second, and a button remade under the pointer loses its press. -->
                <Button
                    v-for="choice in choices"
                    :key="choice.hours"
                    size="small"
                    tier="boring"
                    :disabled="busy"
                    @pointerenter="aimedHours = choice.hours"
                    @focus="aimByKeyboard($event, choice)"
                    @blur="aimedHours = undefined"
                    @click="choose(choice.until)"
                >
                    <span class="flex flex-col items-center">
                        <span class="whitespace-nowrap">{{
                            choice.capped ? formatClock(choice.until) : t(`agents.keepWarm.hours`, { hours: choice.hours })
                        }}</span>
                        <span class="flex items-baseline gap-1 text-2xs text-subtle">
                            <Icon name="refresh" role="img" :aria-label="t(`agents.promptCache.refreshes`)" /><span class="tabular-nums">{{
                                choice.refreshes
                            }}</span>
                        </span>
                    </span>
                </Button>
            </div>
        </div>
        <p v-if="refusal !== undefined" class="m-0 text-warning">{{ refusal }}</p>
    </div>
</template>
