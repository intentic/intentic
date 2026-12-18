<!-- What this chat's last turn said it left undone, one line of the dock over its composer: counted by kind, opened onto its items, each carried on or set aside. -->
<script lang="ts">
import { reactive } from "vue";

// Which conversations' lists the reader opened, by the run that left them, for this window's life: switching tabs and
// back keeps one open, and the next turn's list starts folded again.
const opened = reactive(new Set<string>());
</script>

<script setup lang="ts">
import type { LeftOpenItem } from "@intentic/sandbox-contract/schemas/agents";
import { Button, type IconName, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { usePaneView } from "../../../../models/conversations/panel/useChat-view";
import { focusComposer } from "../../../../models/conversations/tabs/useChat-tabs";
import { useAgents } from "../../../../models/fleet/useAgents";
import { useSandbox } from "../../../../client/sandbox/useSandbox";
import { useSandboxScope } from "../../../../client/sandbox/scope/useSandboxScope";
import ChatDockRow from "../dock/ChatDockRow.vue";
import { type LeftOpenGroup, leftOpenLine } from "./leftOpenLine";
import { useRolloutsOnLanded } from "./rolloutHome";

// A CLOSING'S "STILL OPEN" PART, KEPT WHERE THE NEXT MESSAGE IS WRITTEN. The sandbox reads it off the turn's own reply
// and sorts it (the daemon's conversations/left-open/), so it stays here after the reply has scrolled away, and the
// card stays out of Finished, until each item is carried on or set aside. Carrying one on puts it in the composer
// rather than sending it: the reader's own words go with it, and the send keeps every rule a send has.
//
// ONE LINE, NOT A LIST. Drawn whole it stood 220px over the composer at five items and 330 at eight, right under the
// reply that had just said the same things. So it folds to its count by kind ("3 for you · 2 to roll out") and opens on
// a press; one item is the line itself. Rollouts are said by the Landed line while it is up (rolloutHome.ts).

const t = useT();
const { conversation, streaming, draft } = usePaneView();
const { agentById, setAsideLeftOpen } = useAgents();
const { reachable } = useSandbox();
const scope = useSandboxScope();
const rolloutsOnLanded = useRolloutsOnLanded();

const agent = computed(() => agentById(conversation.value.conversationId));
const leftOpen = computed(() => (streaming.value ? undefined : agent.value?.leftOpen));
const line = computed(() => leftOpenLine(leftOpen.value, rolloutsOnLanded.value));
const only = computed(() => (line.value.items.length === 1 ? line.value.items[0] : undefined));

const GLYPH = { work: `wrench`, owner: `approvals`, rollout: `upload` } as const satisfies Record<NonNullable<LeftOpenItem[`kind`]>, IconName>;
const glyphOf = (item: LeftOpenItem): IconName => (item.kind === undefined ? `circle` : GLYPH[item.kind]);

const COUNTED = {
    owner: (count: number) => t(`chat.chatLeftOpen.forYou`, { count }),
    work: (count: number) => t(`chat.chatLeftOpen.toDo`, { count }),
    rollout: (count: number) => t(`chat.chatLeftOpen.toRollOut`, { count }),
} as const satisfies Record<LeftOpenGroup, (count: number) => string>;
const counted = computed(() => line.value.counts.map(({ group, count }) => COUNTED[group](count)).join(` · `));

const foldKey = computed(() => `${conversation.value.conversationId}:${leftOpen.value?.run ?? ``}`);
const open = computed(() => opened.has(foldKey.value));
const toggle = (): void => {
    if (!opened.delete(foldKey.value)) {
        opened.add(foldKey.value);
    }
};

const carryOn = (items: readonly LeftOpenItem[]): void => {
    const listed = items.length === 1 ? (items[0]?.text ?? ``) : items.map((item) => `- ${item.text}`).join(`\n`);
    draft.value = draft.value.trim() === `` ? t(`chat.chatLeftOpen.carryOnWith`, { items: listed }) : `${draft.value}\n\n${listed}`;
    focusComposer();
};

// Only what this line lists: rollouts the Landed line says stay until it lets them go.
const setAside = (items: readonly LeftOpenItem[]): void => {
    const held = leftOpen.value;
    if (held !== undefined) {
        void setAsideLeftOpen(
            conversation.value.conversationId,
            held,
            items.map((item) => item.id),
            scope.at(),
        );
    }
};
</script>

<template>
    <!-- One item: the line is that item, with its own two presses. -->
    <ChatDockRow
        v-if="only !== undefined"
        :icon="glyphOf(only)"
        :tone="line.calls ? `ask` : `quiet`"
        :kind="t(`chat.chatLeftOpen.title`)"
        :title="only.text"
        prose
        role="status"
        data-left-open
    >
        <template #actions>
            <Button size="small" thumb tier="boring" :disabled="!reachable" @click="setAside([only])">{{ t(`chat.chatLeftOpen.setAside`) }}</Button>
            <Button size="small" thumb tier="accent" @click="carryOn([only])">{{ t(`chat.chatLeftOpen.carryOn`) }}</Button>
        </template>
    </ChatDockRow>
    <!-- Several: their count by kind, and the list on a press, each row's presses showing where the pointer is. -->
    <ChatDockRow
        v-else-if="line.items.length > 1"
        icon="list-check"
        :tone="line.calls ? `ask` : `quiet`"
        :title="t(`chat.chatLeftOpen.title`)"
        :opens="open ? undefined : t(`chat.chatLeftOpen.show`)"
        role="status"
        data-left-open
        :data-left-open-folded="!open || undefined"
        @open="toggle"
    >
        <template #meta>{{ counted }}</template>
        <template #tail>
            <button
                type="button"
                :class="ui.iconButton({ size: `sm` })"
                :aria-expanded="open"
                :aria-label="open ? t(`chat.chatLeftOpen.hide`) : t(`chat.chatLeftOpen.show`)"
                v-tooltip.top="open ? t(`chat.chatLeftOpen.hide`) : t(`chat.chatLeftOpen.show`)"
                @click="toggle"
            >
                <Icon :name="open ? `chevron-down` : `chevron-up`" class="text-2xs" />
            </button>
        </template>
        <template #actions>
            <Button size="small" thumb tier="boring" :disabled="!reachable" @click="setAside(line.items)">{{ t(`chat.chatLeftOpen.setAsideAll`) }}</Button>
            <Button size="small" thumb tier="accent" @click="carryOn(line.items)">{{ t(`chat.chatLeftOpen.carryOnAll`) }}</Button>
        </template>
        <ul v-if="open" class="flex flex-col">
            <li v-for="item in line.items" :key="item.id" class="group/item relative flex min-w-0 items-start gap-(--chat-card-gap) py-0.5" data-left-open-item>
                <span class="flex h-4 w-(--chat-card-mark) shrink-0 items-center justify-center" aria-hidden="true">
                    <Icon :name="glyphOf(item)" class="text-xs text-subtle" />
                </span>
                <span class="min-w-0 flex-1 py-px text-content">{{ item.text }}</span>
                <!-- At rest the rows are words only, the whole width theirs; a row's presses show over its end, on the line's own
                     fill, under the pointer or the keyboard. On touch they stand beside the words, always shown. -->
                <span
                    class="flex shrink-0 items-center gap-3 self-start py-px transition-opacity pointer-fine:absolute pointer-fine:top-0.5 pointer-fine:right-0 pointer-fine:bg-[linear-gradient(to_right,transparent,var(--chat-dock-fill)_1.5rem)] pointer-fine:pl-8 pointer-fine:opacity-0 group-hover/item:opacity-100 group-focus-within/item:opacity-100"
                >
                    <button
                        type="button"
                        :class="ui.textButton({ tone: `quiet`, size: `xs`, flush: true }, `pointer-coarse:-my-2.5 pointer-coarse:py-2.5`)"
                        :disabled="!reachable"
                        @click="setAside([item])"
                    >
                        {{ t(`chat.chatLeftOpen.setAside`) }}
                    </button>
                    <button type="button" :class="ui.textButton({ tone: `quiet`, size: `xs`, flush: true }, `pointer-coarse:-my-2.5 pointer-coarse:py-2.5`)" @click="carryOn([item])">
                        {{ t(`chat.chatLeftOpen.carryOn`) }}
                    </button>
                </span>
            </li>
        </ul>
    </ChatDockRow>
</template>
