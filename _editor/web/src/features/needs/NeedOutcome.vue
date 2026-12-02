<!-- How a closed need ended, in one line under its title: only what the title and its chip do not already say. Who
     answered when it was not the reader, their word back on a decline, the settings a change moved, the name a new
     connection took, what a yes changed on a computer's power settings, a grant that went to the role, what the agent
     saw when it closed one on its own word, when a queued call went through on its yes, and the one case worth a
     reader's attention: an agent that has not heard yet. The daemon's own sentence ("…now has the change applied")
     restates the chip, so it is said only where it carries the fact, and the agent's case folds behind a press, with
     the exact call a queued need was about. -->
<script setup lang="ts">
import type { Need } from "@intentic/sandbox-contract/schemas/needs";
import { timeAgo } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import ChatAgentCase from "../../components/card/ChatAgentCase.vue";
import ChatCardOutcome from "../../components/card/ChatCardOutcome.vue";
import ChatCardPerson from "../../components/card/ChatCardPerson.vue";
import { useSomeoneElse } from "../../components/card/cardPerson";
import { declineNote, unheardLine } from "../../models/needs/needStatus";
import NeedChangeFacts from "./NeedChangeFacts.vue";
import NeedQueuedCall from "./queued/NeedQueuedCall.vue";

const t = useT();

const { need } = defineProps<{ need: Need }>();

const someoneElse = useSomeoneElse();
const met = computed(() => need.status === `met`);
const subject = computed(() => need.subject);
const note = computed(() => declineNote(need));
// A no the daemon gave a reason for (what it was for went away) keeps that reason; a plain no says nothing past its chip.
const reason = computed(() => (need.status === `declined` && note.value === undefined && need.outcome ? need.outcome : undefined));
const change = computed(() => (met.value && subject.value.kind === `capability` && subject.value.mode === `change` ? subject.value : undefined));
// The one met sentence that names something the title cannot: the connection a new one was saved as.
const connected = computed(() => (met.value && subject.value.kind === `capability` && subject.value.mode === `connect` ? need.outcome : undefined));
// What a yes changed on that computer, in the daemon's words: "Done" says the card was answered, not what it does now. A
// WSL memory card's says what was written and that the VM keeps its old size until WSL restarts.
const power = computed(() => (met.value && (subject.value.kind === `host-power` || subject.value.kind === `wsl-memory`) ? need.outcome : undefined));
// Closed by the agent (`needs done`) after a person said in the chat it was fixed: what its retry showed, since no
// person pressed anything on the card.
const byAgent = computed(() => (met.value && need.byAgent === true ? need.outcome : undefined));
const role = computed(() =>
    met.value && subject.value.kind === `grant` && subject.value.scope === `persona` ? subject.value.role : undefined,
);
const unheard = computed(() => unheardLine(need));
// A queued call: what was allowed or declined folds behind the press, and a yes says whether the call has gone through
// since (a yes is spent once, when the agent makes the same call), or that the agent was woken to make it.
const queued = computed(() => (subject.value.kind === `queued` ? subject.value : undefined));
const ran = computed(() => {
    if (!met.value || queued.value === undefined) {
        return undefined;
    }
    if (queued.value.usedAt !== undefined) {
        return t(`needs.queued.ran`, { when: timeAgo(queued.value.usedAt) });
    }
    return need.told === `turn` ? t(`needs.queued.woken`) : undefined;
});
const facts = computed(
    () =>
        someoneElse(need.answeredBy) ||
        [note.value, reason.value, connected.value, power.value, byAgent.value, role.value, ran.value, unheard.value].some((fact) => fact !== undefined && fact !== ``) ||
        change.value !== undefined,
);
const more = computed(() => (queued.value !== undefined ? t(`chat.cardOutcome.details`) : need.why ? t(`chat.cardOutcome.why`) : undefined));
</script>

<template>
    <ChatCardOutcome :facts="facts" :more="more">
        <ChatCardPerson :who="need.answeredBy" />
        <q v-if="note" class="min-w-0 text-xs text-content/85" data-need-note>{{ note }}</q>
        <span v-if="reason" class="min-w-0">{{ reason }}</span>
        <NeedChangeFacts v-if="change" :subject="change" />
        <span v-if="connected" class="min-w-0">{{ connected }}</span>
        <span v-if="power" class="min-w-0" data-need-power>{{ power }}</span>
        <span v-if="byAgent" class="min-w-0" data-need-by-agent>{{ byAgent }}</span>
        <span v-if="role" class="min-w-0">{{ t(`needs.card.onRole`, { role }) }}</span>
        <span v-if="ran" class="min-w-0" data-need-ran>{{ ran }}</span>
        <span v-if="unheard" class="inline-flex min-w-0 items-center gap-1.5" data-need-unheard><Icon name="clock" class="shrink-0" />{{ unheard }}</span>
        <template #folded>
            <NeedQueuedCall v-if="queued" :subject="queued" />
            <ChatAgentCase v-if="need.why" :text="need.why" />
        </template>
    </ChatCardOutcome>
</template>
