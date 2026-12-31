<!-- What this chat's last reply left for the reader, one line of the dock: what it asked, one question at a time, and what it offers besides, all of it answered in one message. -->
<script setup lang="ts">
import type { LeftOpenItem } from "@intentic/sandbox-contract/schemas/agents";
import { Button, Notice, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, nextTick, ref, useTemplateRef, watch } from "vue";
import { usePaneView } from "../../../../models/conversations/panel/useChat-view";
import ChatAnswerField from "../../composer/answer/ChatAnswerField.vue";
import { secretGiven } from "../../composer/answer/secretAnswer";
import { kindWord } from "../asks/askWords";
import ChatDockLine from "../../dock/ChatDockLine.vue";
import { type DockAlong, useDock } from "../../dock/dockSeats";
import type { NeedsYou } from "../needsYou/needsYou";
import NeedsYouList from "../needsYou/NeedsYouList.vue";
import { isAnswered, isOffer, type LeftAnswer, leftFilesAt, leftKind, type LeftPick, picksOf, pickWord } from "./leftAnswers";

// ANSWERED WHERE IT IS READ. A question the turn only wrote into its reply is no ask card: nothing holds the turn open for
// it, and answering meant scrolling back and typing "1. yes 2. you decide" against a list.
//
// ONE QUESTION AT A TIME, IN FULL (2026-12-27). Five of them drawn as a list took 337px over the composer, more than half
// of a side pane. Now the line is the first one still to answer; a press answers it and brings up the next, and with none
// left the line says so and sends them together (leftAnswers.ts). One thing alone is answered there and then. The count
// opens the line out into all that waits on the reader (NeedsYouList), to answer in another order, each in words of its
// own, or take one back. Any of them can be skipped: until 2026-12-28 only one alone could, so with three asked the way
// past the first was to answer it.
//
// WORDS IN THE MESSAGE BOX ARE THE REPLY TO ALL OF IT, SENT AT THE PRESS (dockAnswer.ts), with the answers given so far
// before them. Until 2026-12-28 they were kept as the answer to the one question on the line and nothing was sent, so what
// the box did went by how many were left. A press here that sends takes them along just the same (DockBox).
//
// AN OFFER NEVER ASKS. With offers alone the line is quiet and says the first of them; beside a question they are in the
// list, and the line mentions them once the questions are answered.
//
// AN ANSWER THE AGENT HAS NOTHING TO DO ABOUT ENDS THERE (2026-12-30). "Done" went out as a message like any other, and for a step
// nothing followed from ("Turn on phone notifications") the turn it opened only looked whether the reader had really done it: a
// few minutes' wait and one more reply to read. The sandbox says where that is so (`ends`), and there the press takes the thing
// off, as Skip does. Where the agent goes on from it the press says so before it is made: "Done, go on".
//
// A SECRET IS TYPED ON THE LINE, masked, and never in the message box: what is typed there is a message, and is kept as one.

const props = defineProps<{ needs: NeedsYou }>();

const t = useT();
const { left, front } = props.needs;
const { id, run, forYou, couldDo, items, asks, given, answered, takesAll, sendWords, sendLabel, icon, hint, doLabel, secrets, waits, stuck } = left;

const only = computed(() => (items.value.length === 1 ? items.value[0] : undefined));
const waiting = computed(() => given.value.filter(({ item, answer }) => !isOffer(item) && !isAnswered(answer)).map(({ item }) => item));
const unpicked = computed(() => given.value.filter(({ item, answer }) => isOffer(item) && !isAnswered(answer)).map(({ item }) => item));
/** A question still waiting, or the first offer until the reader has made a selection. */
const current = computed((): LeftOpenItem | undefined => only.value ?? (takesAll.value ? couldDo.value[0] : waiting.value[0]));
// Which question this is of those asked; with them all answered, the last.
const at = computed(() => (current.value === undefined || !asks.value ? forYou.value.length : forYou.value.indexOf(current.value) + 1));

// What it is, where its own words do not say so: a question reads as one.
const oneKind = (item: LeftOpenItem): string | undefined => {
    const kind = leftKind(item);
    return kind === `offer` ? t(`chat.chatLeftOpen.couldAlso`) : kind === `errand` ? kindWord(`other`, t) : undefined;
};
const brief = ({ pick, words, secret, files = [] }: LeftAnswer): string =>
    [pick === undefined ? `` : pickWord(pick), words.trim(), secretGiven(secret) ? `••••` : ``, ...files.map(({ name }) => name)].filter(Boolean).join(`, `);
const line = computed(() => {
    const item = current.value;
    if (item === undefined) {
        // Summarise what Send will take, even after the list closes. An offer already picked is no longer a suggestion.
        const said = answered.value.map(({ item: one, answer }) => {
            if (!isOffer(one)) {
                return brief(answer);
            }
            return `${pickWord(answer.pick ?? `do`)} · ${one.text}`;
        });
        // The count also includes live cards, answered separately. Never call those answered by this message.
        const picked = couldDo.value.length - unpicked.value.length;
        const all = asks.value && picked === 0 && props.needs.total.value === forYou.value.length;
        const prose = picked === 1 && answered.value.every(({ answer }) => answer.words === `` && !answer.files?.length);
        return { kind: all ? t(`chat.chatLeftOpen.allAnswered`) : undefined, title: said.join(` · `), prose };
    }
    return { kind: oneKind(item), title: item.text, prose: asks.value || only.value !== undefined };
});

/** One thing is answered on the line, rather than all of them sent from it. */
const single = computed(() => current.value !== undefined && (only.value !== undefined || asks.value));
// The answers of the thing on the line, the likeliest last, at the end of the line, as every line's bright press is.
// Turning a thing down that stands alone is the line's quiet press, whatever it is.
const presses = computed(() => (current.value === undefined || !single.value ? [] : picksOf(current.value).filter((pick) => pick !== `skip`).toReversed()));
// The value typed for the question on the line, which moves on only as it is given; undefined while words answer it.
const typedSecret = ref<string | undefined>();
const typedWords = ref(``);
const field = useTemplateRef<InstanceType<typeof ChatAnswerField>>(`field`);
const wantsSecret = computed(() => current.value !== undefined && leftKind(current.value) === `secret`);
watch(
    () => current.value?.id,
    () => {
        typedSecret.value = wantsSecret.value ? `` : undefined;
        typedWords.value = ``;
    },
    { immediate: true, flush: `sync` },
);
// A question the reply asked in words may be answered with one too, by the key at the line's end.
const mayBeSecret = computed(() => secrets.offered.value && asks.value && current.value !== undefined && leftKind(current.value) === `open`);
const masks = computed(() => secrets.offered.value && typedSecret.value !== undefined);
const toggleSecret = async (): Promise<void> => {
    typedSecret.value = masks.value ? undefined : ``;
    await nextTick();
    field.value?.focus();
};
const isLast = (pick: LeftPick): boolean => pick === presses.value.at(-1);
/** Whether a press on the one thing there is goes to the agent. */
const goes = (pick: LeftPick): boolean => only.value !== undefined && !left.settles({ item: only.value, answer: { pick, words: `` } });
const pressLabel = (pick: LeftPick): string => {
    if (!goes(pick)) {
        return pickWord(pick);
    }
    return pick === `do` ? doLabel(pickWord(pick)) : pick === `done` ? t(`chat.chatLeftOpen.doneGoOn`) : pickWord(pick);
};
// One alone goes at the press; one of several is kept, which the message says beside the others', and the next comes up. With
// every one of them settled there is nothing to tell the agent, so nothing to send.
const give = (answer: LeftAnswer): void => {
    const item = current.value;
    if (item === undefined) {
        return;
    }
    if (only.value !== undefined) {
        left.reply(item, answer);
        return;
    }
    left.answer(item, answer);
    left.settle();
};
const giveSecret = (): void => {
    if (secretGiven(typedSecret.value) && !waits.value) {
        give({ pick: undefined, words: ``, secret: typedSecret.value });
    }
};
const listed = ref(false);
// What is typed into the secret's field of the question on the line, as its answer.
const takeTyped = (): boolean => {
    if (current.value === undefined || !masks.value || !secretGiven(typedSecret.value)) {
        return false;
    }
    left.answer(current.value, { pick: undefined, words: ``, secret: typedSecret.value });
    return true;
};
// It goes into its own row's field as the list opens over it.
watch(listed, (now) => void (now && takeTyped()), { flush: `sync` });
// What an empty box says: with a question left, that words of one's own do, unless it is a secret's; with each answered, that
// a note can go along. Offers alone ask for nothing, so what is typed under them is the next message.
const reply = computed(() => {
    const noted = answered.value.length > 0 && waiting.value.length === 0;
    return noted ? t(`chat.dock.note`) : asks.value && !masks.value ? t(`chat.dock.ownWords`) : undefined;
});
const dock = useDock();
// A secret typed and not pressed goes with the message as well: the question leaves with the turn, and the value with it.
let underSecret = false;
const store = computed(() =>
    !masks.value || !secretGiven(typedSecret.value)
        ? left.store.value
        : async (): Promise<boolean> => {
              underSecret = takeTyped();
              const value = typedSecret.value;
              const stored = (await left.store.value?.()) ?? true;
              // The answer names it from here: left in its field, it would be one more to store.
              if (stored && typedSecret.value === value) {
                  typedSecret.value = ``;
              }
              return stored;
          },
);
// The question before the reader as they send, where the message would not say which of several it is about.
const carry = (message: string): ReturnType<DockAlong["carry"]> => {
    const about = waiting.value.length > 1 && !listed.value && !underSecret && dock?.addressed.value?.seat === `asked` ? current.value : undefined;
    underSecret = false;
    return left.carry(message, about);
};
// Each read as it is asked for: an answer sent with the box at the press that gives it is among them before this is drawn again.
const along: DockAlong = {
    get hint() {
        return answered.value.length > 0 ? t(`chat.dock.noteHint`) : undefined;
    },
    get uploading() {
        return left.uploading.value;
    },
    get store() {
        return store.value;
    },
    carry,
};
const { staged } = usePaneView();
</script>

<template>
    <ChatDockLine
        v-if="items.length > 0 && front === `reply`"
        :seat="asks ? `asked` : `offered`"
        :about="`${id}:${run}`"
        :icon="asks ? `comments` : `list-check`"
        :tone="asks ? `ask` : `quiet`"
        v-bind="line"
        :count="asks ? waiting.length : couldDo.length"
        :reply="reply"
        :along="along"
        role="status"
        data-left-open
    >
        <!-- What it could also do goes in the same message, so it is offered before that is sent. In its place, why one of the
             answers could not be stored, with nothing sent. -->
        <template v-if="(secrets.notice.value && !masks) || (asks && current === undefined && unpicked.length > 0)" #detail>
            <Notice v-if="secrets.notice.value" :of="secrets.notice.value" />
            <button v-else type="button" :class="ui.textButton({ tone: `quiet`, size: `xs`, flush: true }, `flex max-w-full`)" @click="listed = true">
                <span class="shrink-0">{{ t(`chat.chatLeftOpen.couldAlso`) }}</span>
                <span class="min-w-0 truncate">{{ unpicked[0]?.text }}</span>
                <span v-if="unpicked.length > 1" class="shrink-0 tabular-nums">+{{ unpicked.length - 1 }}</span>
                <Icon name="chevron-right" class="shrink-0 text-3xs" />
            </button>
        </template>
        <!-- With the list open over it, the question's field is its row's. -->
        <template v-else-if="current && masks && !listed" #detail>
            <ChatAnswerField
                :key="current.id"
                ref="field"
                v-model:words="typedWords"
                v-model:secret="typedSecret"
                :at="leftFilesAt(id, current)"
                :placeholder="t(`chat.chatLeftOpen.ownWords`)"
                class="pt-1"
                @enter="giveSecret"
            />
        </template>
        <template #tail><NeedsYouList v-model="listed" :at="at" /></template>
        <template #actions>
            <Button v-if="single" size="small" thumb tier="quiet" :disabled="waits" @click="give({ pick: `skip`, words: `` })">{{ t(`chat.chatLeftOpen.skip`) }}</Button>
            <Button v-else-if="takesAll" size="small" thumb tier="quiet" @click="left.skip(items)">{{ t(`chat.chatLeftOpen.skipAll`) }}</Button>
            <button
                v-if="mayBeSecret"
                type="button"
                :class="ui.iconButton({ size: `md`, on: masks })"
                :aria-pressed="masks"
                :aria-label="t(`chat.answer.asSecret`)"
                v-tooltip.top="t(`chat.answer.asSecretTip`)"
                @click="toggleSecret"
            >
                <Icon name="key" class="text-xs" />
            </button>
            <Button
                v-if="masks"
                size="small"
                thumb
                :tier="only === undefined || staged ? `boring` : `accent`"
                :disabled="!secretGiven(typedSecret) || (only !== undefined && stuck)"
                :loading="waits"
                v-tooltip.top="only === undefined ? undefined : hint"
                @click="giveSecret"
            >
                {{ only === undefined ? t(`chat.answer.next`) : sendLabel(t(`chat.chatLeftOpen.send`, { count: 1 }, 1)) }}
            </Button>
            <!-- Bright only where the press sends: one of several is an answer on its way to the next question. With words in the box,
                 which such a press takes along, the bright press is the box's own, which Enter does. -->
            <Button
                v-for="pick in masks ? [] : presses"
                :key="pick"
                size="small"
                thumb
                :tier="asks && only !== undefined && isLast(pick) && !staged ? `accent` : `boring`"
                :disabled="stuck && goes(pick)"
                v-tooltip.top="goes(pick) ? hint : undefined"
                @click="give({ pick, words: `` })"
            >
                <Icon v-if="goes(pick) && icon && isLast(pick)" :name="icon" class="mr-1 text-2xs" />{{ pressLabel(pick) }}
            </Button>
            <!-- Every question answered, or offers alone: the one message for all of it. -->
            <Button
                v-if="!single"
                size="small"
                thumb
                :tier="takesAll || staged ? `boring` : `accent`"
                :disabled="stuck || (!takesAll && answered.length === 0)"
                :loading="waits"
                v-tooltip.top="hint"
                @click="left.sendAll()"
            >
                <Icon v-if="icon" :name="icon" class="mr-1 text-2xs" />{{ sendWords }}
            </Button>
        </template>
    </ChatDockLine>
</template>
