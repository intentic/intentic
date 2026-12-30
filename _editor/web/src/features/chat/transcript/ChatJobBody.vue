<script setup lang="ts">
import { ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import type { TranscriptJobNews } from "@intentic/sandbox-contract/events/transcript";
import { computed, reactive } from "vue";
import ChatCommandLines from "../tools/shell/ChatCommandLines.vue";
import { lineCountOf, readShell } from "../tools/shell/shellOutput";
import { lines } from "../tools/shell/shellSummary";
import ChatCodeBody from "./ChatCodeBody.vue";

// A background job opened: its command as a shell call's is drawn (ChatCommandLines), then what it printed while the agent
// worked on, a band per time the sandbox told the agent about it (job-news.ts), coloured as a log. The newest band stands
// open, since how far it got is what the reader came for; the ones before it are a line each.

const { command, news } = defineProps<{
    // Empty where only its news is on the page.
    command: string;
    news: readonly TranscriptJobNews[];
}>();

const t = useT();

const shell = computed(() => (command === `` ? undefined : readShell(command, ``, { failed: false, exitCode: undefined })));

// News that said something: a wake with nothing new printed is only the clock, which the row itself counts.
const said = computed(() => news.filter((each) => each.output !== undefined || each.skipped !== undefined));
// Blocked at a prompt, as the last news had it.
const waiting = computed(() => news.at(-1)?.waiting);

// What the reader pressed open or shut, by its place; the rest follow the newest.
const pressed = reactive(new Map<number, boolean>());
const isOpen = (at: number): boolean => pressed.get(at) ?? at === said.value.length - 1;
</script>

<template>
    <div class="chat-inset ml-[calc(var(--chat-edge)+var(--chat-hang))] min-w-0 overflow-hidden text-2xs">
        <ChatCommandLines
            v-if="shell"
            :cwd="shell.cwd"
            :rows="shell.rows"
            class="px-2.5 py-1.5"
            :class="{ 'chat-inset-rule': news.length > 0 }"
        />
        <section v-for="(each, at) in said" :key="at" :class="{ 'chat-inset-rule': at < said.length - 1 || waiting !== undefined }" data-job-news>
            <button
                type="button"
                :class="ui.textButton({ tone: `subtle`, inline: true }, `flex min-h-7 w-full items-center px-2.5 max-md:min-h-9`)"
                :aria-expanded="isOpen(at)"
                @click="pressed.set(at, !isOpen(at))"
            >
                <Icon :name="isOpen(at) ? `chevron-down` : `chevron-right`" class="shrink-0 text-3xs" aria-hidden="true" />
                <span class="min-w-0 flex-1 truncate">{{ t(`chat.chatJobRow.after`, { elapsed: each.elapsed }) }}</span>
                <span class="shrink-0 tabular-nums">{{ lines(lineCountOf(each.output ?? ``) + (each.skipped ?? 0)) }}</span>
            </button>
            <template v-if="isOpen(at)">
                <p v-if="each.skipped" class="px-3 text-subtle">{{ t(`chat.chatJobRow.earlierLines`, { count: each.skipped }, each.skipped) }}</p>
                <ChatCodeBody v-if="each.output" bare wrap :code="each.output" lang="log" class="-mt-1 pb-0.5" />
            </template>
        </section>
        <p v-if="waiting !== undefined" class="px-2.5 py-1.5 text-warning">{{ t(`chat.chatJobRow.waitsForInput`, { program: waiting }) }}</p>
        <p v-else-if="news.length > 0 && said.length === 0" class="px-2.5 py-1.5 text-subtle">{{ t(`chat.chatJobRow.nothingPrinted`) }}</p>
    </div>
</template>
