<script setup lang="ts">
import type { AgentReply } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import type { ChildMove, ChildRun } from "@intentic/sandbox-contract/events/requests";
import { ContextMenu, toneFill, ui } from "@intentic/ui";
import type { MenuItem } from "primevue/menuitem";
import { useT } from "@intentic/ui/i18n";
import { computed, inject, ref } from "vue";
import { RouterLink } from "vue-router";
import { here, page } from "../../../../lib/routes/links";
import { computerAgents } from "../../../../client/sandbox/useDaemonRoutes";
import { type CardAnswer, SKIP_CALL } from "../../../../models/conversations/session/cardReplies";
import ChatCommandBlock from "../../../../components/ChatCommandBlock.vue";
import CommandPlace from "../../../../components/card/CommandPlace.vue";
import type { ChatMessage } from "../../../../models/conversations/transcript/transcript";
import ChatCard, { CARD_ANSWERS_WITHHELD } from "../../../../components/ChatCard.vue";
import ChatChildAgentAsk from "./ChatChildAgentAsk.vue";
import ChatToolDiff from "../../tools/ChatToolDiff.vue";
import ChatDecisionButton from "../../../../components/ChatDecisionButton.vue";
import { permissionStatus } from "./cardStatus";

const t = useT();

const props = defineProps<{ message: ChatMessage; settling: boolean; reply: (answer: CardAnswer) => Promise<void> }>();
const card = computed(() => props.message.permission!);

// The child-agent gate's request carries the child it is about; every other permission ask carries none.
const child = computed(() => card.value.child);
const pending = computed(() => card.value.status === `pending`);
// A reader who follows this chat without driving it reads the ask; its answers, and the run picker, are not theirs.
const withheld = inject(CARD_ANSWERS_WITHHELD, undefined);
const answering = computed(() => withheld?.value === undefined);
// The owner's pick for a start, held here until the allow carries it; a settled card reads what started off its own row.
const staged = ref<ChildRun | undefined>(undefined);
const livePick = computed(() => (pending.value ? staged.value : undefined));

// A child-agent ask is titled by the child's task, the line a reader tells one card from the next by, under its move in a
// quiet line; one with no task says its move as the title. Not the provider, which the run's own logo and name say below,
// and which the owner may still change there.
const childKind = (move: ChildMove): string => {
    switch (move) {
        case `spawn`:
            return t(`chat.chatChildAgentAsk.spawnKind`);
        case `send`:
            return t(`chat.chatChildAgentAsk.sendKind`);
        case `answer`:
            return t(`chat.chatChildAgentAsk.answerKind`);
    }
};
const childTitle = (move: ChildMove): string => {
    switch (move) {
        case `spawn`:
            return t(`chat.chatChildAgentAsk.spawnTitle`);
        case `send`:
            return t(`chat.chatChildAgentAsk.sendTitle`);
        case `answer`:
            return t(`chat.chatChildAgentAsk.answerTitle`);
    }
};
const childVerb = (move: ChildMove): string => {
    switch (move) {
        case `spawn`:
            return t(`chat.chatChildAgentAsk.spawn`);
        case `send`:
            return t(`chat.chatChildAgentAsk.send`);
        case `answer`:
            return t(`chat.chatChildAgentAsk.answer`);
    }
};

// Header: the bridge's rendered prompt sentence, else a short noun phrase, else the bare tool name. A child-agent ask is
// titled here instead, by its task under its move.
const title = computed(() => {
    const about = child.value;
    if (about !== undefined) {
        return about.task ?? childTitle(about.move);
    }
    return card.value.title ?? card.value.displayName ?? card.value.toolName;
});
const kind = computed(() => (child.value?.task === undefined ? undefined : childKind(child.value.move)));
// WHY A CHILD-AGENT ASK WAS RAISED, said while it waits and dropped once answered. Only outside content in the turn is
// worth the owner's eye here, so only that is said, in their words with the way to decide it for good; the gate's own
// `reason` is worded for the agent, and a hold the owner's own rule makes needs no explaining to them.
// The source names a conversation in backticks (turn-taint.ts taintWords): those parts are set as code.
const outside = computed(() =>
    child.value === undefined || !pending.value || card.value.outside === undefined
        ? undefined
        : card.value.outside.split(`\``).map((text, index) => ({ text, code: index % 2 === 1 })),
);
const allowLabel = computed(() => (child.value === undefined ? t(`chat.chatMessageView.allowOnce`) : childVerb(child.value.move)));

// Command disclosure, closed by default, per-decision only: the card's title already states the safety judgment. Nobody
// judged the command of an agent on this computer, and it is what the reader is asked about, so there it stands open while
// it waits, with no pill to fold it into.
const commandOpen = ref(false);
const commandStands = computed(() => computerAgents.value && pending.value);
// The judge's sentence when it adds to the title, else the runtime's own description; one line with the command's pill.
const sentence = computed(() => card.value.explain ?? card.value.description);
// What an edit would change, off the step the card is about (PermissionAsk.call): asked before it is made, so the reader
// says yes to the change rather than to a file's name. Only while it waits; settled, the step says it.
const edits = computed(() => {
    const { call } = card.value;
    const step = !pending.value || call === undefined ? undefined : props.message.tools?.find((tool) => tool.id === call);
    return (step?.content ?? []).flatMap((entry) => (entry.type === `diff` ? [entry] : []));
});
// The pill previews the program's first line, so a settled card says what ran without being opened.
const commandHead = computed(() => card.value.program?.text.split(`\n`).find((line) => line.trim() !== ``)?.trim());
const toggleCommand = (): void => {
    commandOpen.value = !commandOpen.value;
};
// The sentence opens the command too, but not under a hand selecting words in it to copy.
const toggleFromSentence = (): void => {
    if (card.value.program !== undefined && !commandStands.value && (window.getSelection()?.toString() ?? ``) === ``) {
        toggleCommand();
    }
};

type Allowing = Exclude<Extract<AgentReply, { kind: `permission` }>[`decision`], `deny`>;

// Allowing a start carries the owner's pick with it, when there is one; the daemon starts the child on that instead.
// `keep` answers the card's lasting yes (its keepLabel) rather than its always-label one.
const allow = (decision: Allowing = `once`, keep?: true): Promise<void> => {
    const pick = livePick.value;
    const answer = keep === undefined ? { kind: `permission` as const, decision } : { kind: `permission` as const, decision, keep };
    return props.reply(pick === undefined ? answer : { ...answer, child: pick });
};

// THE ALLOW MENU. Allow once stays the one-press default; the wider yeses fold behind its caret, narrowest first: what
// this card's own gate can remember (a rule, a tool, a secret, installs), then what it keeps past this conversation (a
// host added to a secret's host guard, only the owner's pick of which is kept), then everything in this conversation. A card
// that always asks (a hard rule, a restart other conversations feel, an owner-only change) offers no "everything",
// since no standing yes would answer it. Each row answers at once: picking a scope is the decision, not a setting.
// An agent on this computer itself (local/agents/) asks about every call it makes, so there the yes to everything is a
// press of its own beside this one rather than a row to go looking for; the composer's mode says so from then on, and is
// where it is taken back.
const menu = ref<{ show: (event: Event) => void }>();
// Only on a call of the agent's own, which its card names: a site in the reader's browser, and a payment there, is allowed
// on its own card and by no yes to everything (host-agents browser/consent.ts).
const offersAll = computed(() => computerAgents.value && card.value.call !== undefined && card.value.alwaysAsks !== true);
const wider = computed<MenuItem[]>(() => [
    ...(card.value.alwaysLabel === undefined ? [] : [{ label: card.value.alwaysLabel, icon: `lock`, command: () => void allow(`always`) }]),
    ...(card.value.keepLabel === undefined ? [] : [{ label: card.value.keepLabel, icon: `globe`, command: () => void allow(`always`, true) }]),
    ...(card.value.alwaysAsks === true || computerAgents.value
        ? []
        : [
              {
                  label: t(`chat.chatMessageView.allowEverything`),
                  icon: `bolt`,
                  hint: t(`chat.chatMessageView.allowEverythingHint`),
                  command: () => void allow(`everything`),
              },
          ]),
]);
const allowItems = computed<MenuItem[]>(() => [
    { label: allowLabel.value, icon: `check`, hint: t(`chat.chatMessageView.allowOnceHint`), command: () => void allow() },
    { separator: true },
    ...wider.value,
]);
</script>

<template>
    <!-- The safety judge's own verdict sentence on this program, never from the gated agent's own words; wraps in full. -->
    <!-- A child-agent ask wears the subagent's own mark, the one its row carries once it runs, so the two read as one thread. -->
    <ChatCard :icon="child ? `users` : `shield`" :prose="!child || pending" :title="title" :kind="kind" :status="permissionStatus(card)">
        <div class="chat-card-body flex flex-col gap-2.5">
            <!-- The reason to be careful, first and plain: a tinted strip on the card, not a box, with the rule that decides it. -->
            <p
                v-if="outside"
                :class="toneFill(`warning`, `strong`, `flex min-w-0 items-start gap-2 rounded-md px-2.5 py-1.5 text-xs leading-snug text-content`)"
                data-child-reason
            >
                <Icon name="exclamation-triangle" class="shrink-0 text-warning" aria-hidden="true" />
                <span class="min-w-0">
                    {{ t(`chat.chatChildAgentAsk.outside`) }}
                    <template v-for="(part, index) in outside" :key="index"
                        ><code v-if="part.code" class="font-mono text-2xs">{{ part.text }}</code
                        ><template v-else>{{ part.text }}</template></template
                    >.
                    <RouterLink
                        :to="here(page.sandboxSettings(`guardrails`))"
                        class="ml-1 whitespace-nowrap text-warning underline decoration-dotted underline-offset-3 hover:decoration-solid"
                        >{{ t(`chat.chatChildAgentAsk.setRule`) }}</RouterLink
                    >
                </span>
            </p>
            <ChatChildAgentAsk
                v-if="child"
                :ask="child"
                :staged="livePick"
                :repointable="pending && child.move === `spawn` && answering"
                :disabled="settling"
                :settled="!pending"
                @repoint="staged = $event"
            />

            <!-- One line: the sentence (shown only when it adds to the title: a hard-rule consequence, a machine name) on the
                 left, the command's pill on the right. Click-to-reveal, not a hover, so the command stays reachable on touch
                 and keyboard; the pill is the control, and a press on the sentence opens it too. -->
            <!-- Wraps rather than squeezes: in a narrow pane the pill drops under the sentence instead of folding it into a column. -->
            <div v-if="sentence || (card.program && !commandStands)" class="flex min-w-0 flex-wrap items-start justify-between gap-x-3 gap-y-1.5">
                <span
                    v-if="sentence"
                    class="min-w-0 grow basis-64 text-xs leading-relaxed text-content/85"
                    :class="card.program && !commandStands && `cursor-pointer transition-colors hover:text-content`"
                    data-permission-sentence
                    @click="toggleFromSentence"
                    >{{ sentence }}</span
                >
                <button
                    v-if="card.program && !commandStands"
                    type="button"
                    :class="ui.chip({ on: commandOpen }, `mt-px max-w-[min(18rem,100%)] shrink-0`)"
                    :aria-expanded="commandOpen"
                    :aria-label="commandOpen ? t(`chat.chatMessageView.hideCommand`) : t(`chat.chatMessageView.showCommand`)"
                    data-command-pill
                    @click="toggleCommand"
                >
                    <Icon name="terminal" class="shrink-0 text-2xs text-subtle" />
                    <span class="min-w-0 truncate font-mono">{{ commandHead ?? t(`chat.chatMessageView.showCommand`) }}</span>
                    <Icon :name="commandOpen ? 'chevron-up' : 'chevron-down'" class="shrink-0 text-2xs" />
                </button>
            </div>
            <!-- Shown on the card before the command is opened, since the owner's yes is kept for this folder and environment. -->
            <CommandPlace v-if="card.program" :cwd="card.program.cwd" :environment="card.program.in" />
            <ChatCommandBlock v-if="card.program && (commandOpen || commandStands)" :program="card.program" />

            <ChatToolDiff
                v-for="edit in edits"
                :key="edit.path"
                class="max-h-64 !ml-0 overflow-y-auto"
                :path="edit.path"
                :old-text="edit.oldText"
                :new-text="edit.newText"
                :truncated="edit.truncated"
            />

            <span v-if="card.path" class="font-mono text-2xs leading-snug text-subtle">{{ card.path }}</span>
            <span v-if="card.reason && !child" class="text-2xs leading-snug text-subtle">{{
                t(`chat.chatMessageView.requestedBecause`, { reason: card.reason })
            }}</span>
        </div>

        <template v-if="pending" #actions>
            <!-- The two refusals are quiet, so the yes is the one press that stands out. -->
            <!-- A refusal of this one call that lets the turn go on: the agent is told to carry on another way, or without it. -->
            <ChatDecisionButton
                tone="quiet"
                :disabled="settling"
                v-tooltip.bottom="t(`chat.words.keepsGoing`)"
                @click="reply(SKIP_CALL)"
                >{{ t(`ui.action.skip`) }}</ChatDecisionButton
            >
            <!-- Like the question card's Dismiss: a refusal with no redirect ends the turn, which is what its word says. -->
            <ChatDecisionButton
                tone="quiet"
                :disabled="settling"
                v-tooltip.bottom="t(`chat.words.stopsTurn`)"
                @click="reply({ kind: 'permission', decision: 'deny' })"
                >{{ t(`ui.action.stop`) }}</ChatDecisionButton
            >
            <ChatDecisionButton
                v-if="offersAll"
                tone="secondary"
                :disabled="settling"
                v-tooltip.bottom="t(`chat.computer.allowAllTip`)"
                @click="allow(`everything`)"
                >{{ t(`chat.computer.allowAll`) }}</ChatDecisionButton
            >
            <!-- One split control: the press is Allow once, the caret opens every wider yes this card can take. -->
            <span class="inline-flex items-stretch gap-px">
                <ChatDecisionButton
                    tone="primary"
                    icon="check"
                    :class="wider.length > 0 && `rounded-r-none`"
                    :disabled="settling"
                    @click="allow()"
                    >{{ allowLabel }}</ChatDecisionButton
                >
                <ChatDecisionButton
                    v-if="wider.length > 0"
                    tone="primary"
                    class="rounded-l-none !px-1.5"
                    :disabled="settling"
                    :aria-label="t(`chat.chatMessageView.allowMore`)"
                    aria-haspopup="menu"
                    @click="menu?.show($event)"
                >
                    <Icon name="chevron-down" class="text-2xs" />
                </ChatDecisionButton>
            </span>
            <ContextMenu v-if="wider.length > 0" ref="menu" :model="allowItems" :min-width="16" />
        </template>
    </ChatCard>
</template>
