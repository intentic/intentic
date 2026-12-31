<script setup lang="ts">
import { type CodeToken, Markdown, useHighlighter, useLatest } from "@intentic/ui";
import { computed, shallowRef, watch } from "vue";
import { messageDecorator } from "../../../../models/contacts/rich/messageMarkdown";
import { figureColumns, type FileLook, leadOf } from "../../../../models/contacts/rich/messageFiles";
import { resolveFile } from "../../../../models/workspace/tree/fileType";
import { sheetOfDelimited } from "../../../../models/workspace/viewers/delimitedSheet";

// THE FIRST LINES OF A FILE OF TEXT, as its kind is read: a table's as a table with its figures set to the right,
// markdown as prose under the rules a contact's words are held to, and anything else as its own lines, coloured by the
// grammar its name names. Lines are cut at the edge rather than wrapped, as this is a glance: the whole file opens on a
// press of whatever holds this (FileCard, FileQuickLook).

const props = defineProps<{
    name: string;
    look: FileLook;
    text: string;
    /** How many of its lines. */
    lines: number;
    /** Each line's number beside it, where there is room to look a line up. */
    numbered?: boolean;
}>();

// A table a card can show without becoming a wall of cells; the rest is there once it is opened.
const COLUMNS = 6;

const lead = computed(() => leadOf(props.text, props.lines));
const rows = computed(() => (props.look === `table` ? sheetOfDelimited(lead.value.text, props.name).rows.map((row) => row.slice(0, COLUMNS)) : []));
const figures = computed(() => figureColumns(rows.value));
const decorate = messageDecorator();

const { tokenizeLines } = useHighlighter();
const tokens = shallowRef<readonly (readonly CodeToken[])[]>();
const latest = useLatest();
watch(
    () => (props.look === `text` ? lead.value.text : undefined),
    (text) => {
        const isLatest = latest();
        tokens.value = undefined;
        const lang = resolveFile(props.name, undefined).lang;
        if (text === undefined || lang === undefined) {
            return;
        }
        tokenizeLines(text, lang).then(
            (coloured) => {
                if (isLatest()) {
                    tokens.value = coloured;
                }
            },
            () => undefined,
        );
    },
    { immediate: true },
);
const plain = computed(() => lead.value.text.split(`\n`));
</script>

<template>
    <table v-if="look === `table`" class="w-full text-2xs leading-relaxed tabular-nums" data-file-lead="table">
        <tbody>
            <tr v-for="(row, index) in rows" :key="index">
                <component
                    :is="index === 0 ? `th` : `td`"
                    v-for="(cell, column) in row"
                    :key="column"
                    :scope="index === 0 ? `col` : undefined"
                    class="max-w-40 truncate py-0.5 pr-4 last:pr-0"
                    :class="[figures[column] ? `text-right` : `text-left`, index === 0 ? `font-medium text-muted` : `text-content`]"
                    >{{ cell }}</component
                >
            </tr>
        </tbody>
    </table>
    <Markdown v-else-if="look === `prose`" :source="lead.text" :decorate="decorate" class="chat-markdown chat-markdown-compact pointer-events-none break-words" data-file-lead="prose" />
    <div v-else class="font-mono text-2xs leading-relaxed text-content [tab-size:4]" data-file-lead="text">
        <div v-for="(line, index) in plain" :key="index" class="flex">
            <span v-if="numbered" class="w-10 shrink-0 pr-3 text-right text-subtle tabular-nums select-none">{{ index + 1 }}</span>
            <span class="min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-pre"
                ><template v-if="tokens?.[index]"
                    ><span v-for="(token, at) in tokens[index]" :key="at" :style="token.htmlStyle">{{ token.content }}</span></template
                ><template v-else>{{ line === `` ? ` ` : line }}</template></span
            >
        </div>
    </div>
</template>
