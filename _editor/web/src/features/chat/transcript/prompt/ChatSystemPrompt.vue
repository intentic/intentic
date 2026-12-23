<script setup lang="ts">
import type { ConversationPrompt, PromptSection } from "@intentic/sandbox-contract/schemas/system-prompt";
import type { TurnNote } from "@intentic/sandbox-contract/events/transcript";
import { CopyButton, MarkdownDocument, Modal, Notice, type Tip, ui } from "@intentic/ui";
import { formatCount, formatTokens, timeAgo } from "@intentic/ui/format";
import { computed, ref } from "vue";
import { rpcQuery } from "../../../../client/sandbox/rpcQuery";
import { useSandboxQuery } from "../../../../client/sandbox/useSandboxQuery";
import { useT } from "@intentic/ui/i18n";

// THE ONE PART OF A TURN THE TRANSCRIPT CANNOT SHOW. A preamble note rides the message and is drawn beside it; the
// system prompt — this product's guidance, the role, the workspace's standing rules —
// reaches the model and leaves no trace in the chat, so without this an arriving AGENTS.md and a dropped one look
// alike.
//
// It is one glyph beside the day the conversation opened on (ChatPaneTurns), the column's own "here it began": all of
// it was said before the reader's first word. A glyph and not a chip: it is looked up rarely, so it takes no row of its
// own and keeps to the date's faint ink until pointed at. The context the sandbox sent with that first message (the
// project map, the checks, the skills) is read here too, as a second group, rather than as a paperclip on that message
// that says the same thing. Context added to a LATER message stays beside that message
// (ChatNotes): there the paperclip answers "what changed on this turn", which a list at the top could not.
//
// A chat begins again where it starts fresh, so the same glyph stands on that divider (NoticeFreshStart, `fresh`). What
// was asked there is what the agent still knows of the conversation above, so that comes first, its summary already
// open, and the prompt every session gets comes last.

const props = defineProps<{
    conversationId: string;
    // The notes the session's first message went out with, drawn here instead of on it (ChatPaneTurns).
    notes?: readonly TurnNote[];
    // The session is a fresh start's, not the one the conversation opened on.
    fresh?: boolean;
}>();

const t = useT();

const open = ref(false);

// Fetched on the press, never with the transcript: a composed prompt is tens of kilobytes, and most readers never
// ask for it.
const { query, error } = useSandboxQuery<ConversationPrompt>({
    ...rpcQuery(`agents.systemPrompt`, () => ({ id: props.conversationId })),
    enabled: computed(() => open.value),
});

const disclosure = computed(() => query.data.value?.prompt);
const loading = computed(() => query.isFetching.value && disclosure.value === undefined);
// Nothing recorded happens for one reason only — the conversation's last turn predates this record — so it is said
// plainly rather than drawn as an empty list.
const missing = computed(() => query.isSuccess.value && disclosure.value === undefined);

interface Row {
    readonly key: string;
    readonly title: string;
    // Where it comes from, since the title alone doesn't say whose words these are.
    readonly whence: string;
    // Absent for a runtime that keeps its own prompt: there is a base, and it cannot be read from here.
    readonly text?: string;
    // The words as read, without the heading the row's title already draws; `text` stays what is copied.
    readonly reading?: string;
}

// Written as literal keys rather than a lookup table: the catalogs are checked by reading these call sites, and a key
// reached through a variable reads there as a message nobody asks for.
// A section's size: the characters, measured, and the tokens they come to at the 4 characters a token the daemon's own
// estimates use (@intentic/base CHARS_PER_TOKEN), said as an estimate since the tokenizer is the provider's.
const sizeTip = (characters: number): Tip => ({
    title: t(`chat.chatSystemPrompt.sizeTitle`),
    rows: [
        { label: t(`chat.chatSystemPrompt.sizeCharacters`), value: formatCount(characters) },
        { label: t(`chat.chatSystemPrompt.sizeTokens`), value: formatTokens(Math.ceil(characters / 4)) },
    ],
});

const whenceOf = (source: PromptSection["source"]): string =>
    source === `role`
        ? t(`chat.chatSystemPrompt.whenceRole`)
        : source === `memory`
          ? t(`chat.chatSystemPrompt.whenceMemory`)
          : t(`chat.chatSystemPrompt.whenceGuidance`);

const baseTitle = (base: NonNullable<ConversationPrompt["prompt"]>): string =>
    base.base.kind === `runtime`
        ? t(`chat.chatSystemPrompt.baseRuntime`, { runtime: base.runtime })
        : base.base.kind === `claude`
          ? t(`chat.chatSystemPrompt.baseClaude`)
          : base.base.kind === `custom`
            ? t(`chat.chatSystemPrompt.baseCustom`)
            : // Never labelled as anyone's own prompt: nobody wrote it, a small window is why it is there.
              base.base.kind === `trimmed`
              ? t(`chat.chatSystemPrompt.baseTrimmed`)
              : t(`chat.chatSystemPrompt.baseIntentic`);

// The base as the first row, then the additions in the order the model reads them: one list, top to bottom, is the
// prompt itself.
const rows = computed((): readonly Row[] => {
    const prompt = disclosure.value;
    if (prompt === undefined) {
        return [];
    }
    const base: Row = {
        key: `base`,
        title: baseTitle(prompt),
        // A trimmed base gets its own line for the same reason it gets its own title: the usual one says the prompt was
        // "chosen in your sandbox's agent settings", and this one was chosen by the model's window instead.
        whence:
            prompt.base.kind === `runtime`
                ? t(`chat.chatSystemPrompt.whenceOpaque`)
                : prompt.base.kind === `trimmed`
                  ? t(`chat.chatSystemPrompt.whenceTrimmed`)
                  : t(`chat.chatSystemPrompt.whenceBase`),
        ...(prompt.base.text === undefined ? {} : { text: prompt.base.text, reading: shown(prompt.base.text, baseTitle(prompt)) }),
    };
    return [
        base,
        ...prompt.sections.map((section) => ({
            key: section.source,
            title: section.title,
            whence: whenceOf(section.source),
            text: section.text,
            reading: shown(section.text, section.title),
        })),
    ];
});

const whenceOfNote = ({ carries }: TurnNote): string =>
    carries === `summary`
        ? t(`chat.chatSystemPrompt.whenceSummary`)
        : carries === `messages`
          ? t(`chat.chatSystemPrompt.whenceMessages`)
          : carries === `work`
            ? t(`chat.chatSystemPrompt.whenceWork`)
            : props.fresh
              ? t(`chat.chatSystemPrompt.whenceFreshNote`)
              : t(`chat.chatSystemPrompt.whenceNote`);

const noteKey = (note: TurnNote): string => `note:${note.title}`;

// Already in the transcript, so drawn the moment the dialog opens, whatever the fetch above is still doing. A note's
// first line is its own heading, worded differently from its title (turn-preamble.ts), so any heading is dropped; a
// summary's is the model's own section, which no title repeats.
const rowOfNote = (note: TurnNote): Row => ({
    key: noteKey(note),
    title: note.title,
    whence: whenceOfNote(note),
    text: note.text,
    reading: note.carries === `summary` ? note.text : note.text.replace(/^#{1,6} .*(\n|$)/, ``).trim(),
});

interface Group {
    readonly key: `carried` | `notes` | `prompt`;
    readonly heading: string;
    readonly rows: readonly Row[];
}

// The prompt group is always drawn, since its fetch has states to say; a group of notes only when there are any.
const groups = computed((): readonly Group[] => {
    const notes = props.notes ?? [];
    const noted = (key: `carried` | `notes`, heading: string, held: readonly TurnNote[]): readonly Group[] =>
        held.length === 0 ? [] : [{ key, heading, rows: held.map(rowOfNote) }];
    const prompt: Group = { key: `prompt`, heading: t(`chat.chatSystemPrompt.promptHeading`), rows: rows.value };
    if (!props.fresh) {
        return [prompt, ...noted(`notes`, t(`chat.chatSystemPrompt.notesHeading`), notes)];
    }
    return [
        ...noted(`carried`, t(`chat.chatSystemPrompt.carriedHeading`), notes.filter((note) => note.carries !== undefined)),
        ...noted(`notes`, t(`chat.chatSystemPrompt.freshNotesHeading`), notes.filter((note) => note.carries === undefined)),
        prompt,
    ];
});

// What the session had for a memory, open as the dialog opens: the summary, or the messages where no model wrote one.
const memory = computed(() => {
    const notes = props.fresh ? (props.notes ?? []) : [];
    const note = notes.find(({ carries }) => carries === `summary`) ?? notes.find(({ carries }) => carries === `messages`);
    return note === undefined ? undefined : noteKey(note);
});

// One row open at a time: the list is what the dialog is for, and two open sections bury it.
const opened = ref<string>();
const show = (): void => {
    opened.value ??= memory.value;
    open.value = true;
};
const toggle = (key: string): void => {
    opened.value = opened.value === key ? undefined : key;
};

// Everything that was sent, in one piece, for a reader who wants to diff it or keep it.
const whole = computed(() =>
    rows.value
        .flatMap((row) => (row.text === undefined ? [] : [row.text]))
        .join(`\n\n`)
        .trim(),
);

// A composed piece opens with the very heading the row above it already draws. Dropped from the reading, never from
// what is copied: the row is the title, and printing it twice makes the section look like it starts late.
const shown = (text: string, title: string): string => {
    const [first = ``, ...rest] = text.split(`\n`);
    return first.replace(/^#{1,6} /, ``).trim() === title ? rest.join(`\n`).trim() : text;
};
</script>

<template>
    <!-- In the date's own ink and size, so the day line stays one quiet line; `-my-0.5` keeps the line its height. -->
    <button
        type="button"
        :class="ui.iconButton({ size: `xs`, tone: `subtle`, on: open }, `-my-0.5`)"
        :aria-label="t(`chat.chatSystemPrompt.label`)"
        v-tooltip.bottom="{ title: t(`chat.chatSystemPrompt.tipTitle`), note: fresh ? t(`chat.chatSystemPrompt.tipFreshNote`) : t(`chat.chatSystemPrompt.tipNote`) }"
        @click="show"
    >
        <Icon name="align-left" class="text-2xs" />
    </button>

    <Modal
        v-model:open="open"
        size="lg"
        :header="fresh ? t(`chat.chatSystemPrompt.freshTitle`) : t(`chat.chatSystemPrompt.title`)"
        :description="fresh ? t(`chat.chatSystemPrompt.freshLede`) : t(`chat.chatSystemPrompt.lede`)"
    >
        <div class="flex flex-col gap-5">
            <!-- Groups, each headed: the figure's own word is "Context", so the heading is where "System prompt" is said. -->
            <section v-for="group in groups" :key="group.key" class="flex flex-col gap-2">
                <h3 class="text-xs font-medium text-content">{{ group.heading }}</h3>
                <template v-if="group.key === `prompt`">
                    <div v-if="loading" class="flex items-center gap-2 py-4 text-xs text-muted">
                        <Icon name="spinner" spin />
                        {{ t(`chat.chatSystemPrompt.reading`) }}
                    </div>
                    <Notice v-else-if="error !== undefined" tone="danger" class="text-2xs">{{ error }}</Notice>
                    <Notice v-else-if="missing" tone="info" class="text-2xs">{{ t(`chat.chatSystemPrompt.nothing`) }}</Notice>
                    <!-- Which turn this was, because a role switch or an edited AGENTS.md changes it mid-conversation. -->
                    <p v-else-if="disclosure !== undefined" class="text-2xs text-subtle">
                        {{ t(`chat.chatSystemPrompt.composed`, { runtime: disclosure.runtime, when: timeAgo(disclosure.at, { days: true }) }) }}
                    </p>
                </template>
                <div v-if="group.rows.length > 0" class="flex flex-col border-y border-line-subtle">
                    <div v-for="row in group.rows" :key="row.key" class="flex flex-col border-b border-line-subtle last:border-b-0">
                        <button
                            type="button"
                            class="flex cursor-pointer items-center gap-2 py-2 text-left text-xs transition-colors hover:text-content"
                            :class="opened === row.key ? `text-content` : `text-muted`"
                            :aria-expanded="opened === row.key"
                            @click="toggle(row.key)"
                        >
                            <Icon :name="opened === row.key ? `chevron-down` : `chevron-right`" class="shrink-0 text-2xs" />
                            <span class="min-w-0 flex-1 truncate font-medium">{{ row.title }}</span>
                            <!-- Characters, not tokens: what a section costs is measurable here, what it tokenizes to is not.
                                 The unit is printed, since a bare "19k" read as tokens (2026-12-04); the tooltip gives the
                                 estimate at the repo's 4 characters a token. -->
                            <span
                                v-if="row.text !== undefined"
                                class="shrink-0 font-mono text-2xs text-subtle tabular-nums"
                                v-tooltip.left="sizeTip(row.text.length)"
                            >
                                {{ t(`chat.chatSystemPrompt.charactersShort`, { size: formatTokens(row.text.length) }) }}
                            </span>
                        </button>
                        <!-- Shut until found rather than absent, so find-in-page reaches a section and opens it. -->
                        <div :hidden.attr="opened === row.key ? undefined : `until-found`" @beforematch="opened = row.key">
                            <div v-if="row.text !== undefined" class="pb-3">
                                <p class="mb-2 text-2xs text-subtle">{{ row.whence }}</p>
                                <!-- Capped and scrolled rather than clamped: one of these rows is the whole base prompt. -->
                                <div class="ui-softscroll max-h-[45dvh] overflow-auto" style="--prose-measure: 76ch">
                                    <MarkdownDocument :model-value="row.reading ?? row.text" :label="row.title" />
                                </div>
                                <div class="mt-2 flex justify-end">
                                    <!-- Copies the section as it was sent, heading and all, whatever the reading above dropped. -->
                                    <CopyButton :text="row.text" :label="t(`ui.action.copy`)" />
                                </div>
                            </div>
                            <p v-else class="pb-3 text-2xs text-subtle">{{ row.whence }}</p>
                        </div>
                    </div>
                </div>
                <div v-if="group.key === `prompt` && whole.length > 0" class="flex items-center justify-end gap-2">
                    <CopyButton :text="whole" :label="t(`chat.chatSystemPrompt.copyAll`)" />
                </div>
            </section>
        </div>
    </Modal>
</template>
