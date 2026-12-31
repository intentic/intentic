<!-- The sandboxes the assistant hands work to, on the line under Home's text area: their logos, and a switch for each of the
     reader's own behind them. Where the reader's assistant lives, also the way to have it live somewhere else; in any other
     sandbox only while that one directs some, since one assistant is enough to look for. -->
<script setup lang="ts">
import { Notice, ResponsiveOverlay, SandboxLogo, ToggleSwitch, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref, useTemplateRef } from "vue";
import { useRoute } from "vue-router";
import { useMembers } from "../../../../client/sandbox/useMembers";
import { useSandbox } from "../../../../client/sandbox/useSandbox";
import { useTier } from "../../../../client/sandbox/useTier";
import { isAssistantAlone } from "../../../../lib/routes/placeTab";
import { askWhereAssistantLives, assistantSandbox, ownSandboxes } from "../../../../models/home/assistantSandbox";
import { askToMoveAssistant, assistantAnswer, assistantAsked } from "../../../../models/home/assistantQuestion";
import { useReach } from "./useReach";

const t = useT();
const route = useRoute();
const { active, activeSandboxId, sandboxes } = useSandbox();
const { canShip } = useTier();
const { reach, livesHere, directs, note, changing, notice, change } = useReach();

const title = computed(() => (livesHere.value ? t(`home.reach.titleYours`) : t(`home.reach.title`, { name: active.value?.name ?? `` })));
// A line's worth of logos; the rest are a count beside them.
const LOGOS = 4;
const directed = computed(() => (reach.value ?? []).filter(directs).map(({ sandbox }) => sandbox));
const shown = computed(() => directed.value.slice(0, LOGOS));

// Nothing connected yet and nowhere said for the assistant to live: connecting starts with that question (offer/AssistantOffer.vue).
const asksFirst = computed(() => {
    const own = ownSandboxes(sandboxes.value);
    return assistantSandbox.value === undefined && directed.value.length === 0 && !isAssistantAlone(route) && own.length > 1 && own.some(({ id }) => id === activeSandboxId.value);
});
const offered = computed(() => {
    if (reach.value === undefined || reach.value.length === 0) {
        return false;
    }
    return asksFirst.value ? !assistantAsked.value : livesHere.value || assistantSandbox.value === undefined || directed.value.length > 0;
});

const open = ref(false);
const anchor = useTemplateRef<HTMLElement>(`anchor`);
const press = (): void => {
    if (asksFirst.value) {
        assistantAnswer(false);
        askWhereAssistantLives();
        return;
    }
    open.value = !open.value;
};
const move = (): void => {
    open.value = false;
    askToMoveAssistant();
};

// It was put where only its person works; others let in since could use what it reaches.
const { members } = useMembers({ enabled: () => livesHere.value && canShip.value });
</script>

<template>
    <button
        v-if="offered"
        ref="anchor"
        type="button"
        class="touch-target flex shrink-0 items-center gap-1.5 whitespace-nowrap transition-colors hover:text-content"
        :aria-label="title"
        :aria-expanded="asksFirst ? undefined : open"
        data-home-reach
        @click="press"
    >
        <template v-if="shown.length > 0">
            <SandboxLogo v-for="sandbox in shown" :key="sandbox.id" :size="16" :image="sandbox.image" :name="sandbox.name" class="shrink-0" />
            <span v-if="directed.length > LOGOS" class="tabular-nums">+{{ directed.length - LOGOS }}</span>
        </template>
        <template v-else>{{ t(`home.reach.connect`) }}</template>
    </button>
    <ResponsiveOverlay v-model="open" :anchor="anchor ?? undefined" :header="title" side="top" cross="end" panel-class="w-pop-sm" padded titled>
        <Notice v-if="livesHere && members.length > 0" class="mb-2" tone="warning" size="sm" data-reach-shared>{{
            t(`home.reach.shared`, { name: active?.name ?? `` })
        }}</Notice>
        <ul class="flex max-h-80 flex-col overflow-y-auto overscroll-contain">
            <li v-for="each in reach" :key="each.sandbox.id" class="flex min-h-11 items-center gap-3 py-1" :data-reach="each.sandbox.id">
                <SandboxLogo :size="22" :image="each.sandbox.image" :name="each.sandbox.name" class="shrink-0" />
                <span class="flex min-w-0 flex-1 flex-col">
                    <span class="truncate text-sm text-content">{{ each.sandbox.name }}</span>
                    <span v-if="note(each) !== undefined" class="truncate text-xs text-muted" :title="note(each)">{{ note(each) }}</span>
                </span>
                <!-- A thumb's room round the switch alone: a stray tap on the row must not hand a sandbox over. -->
                <label class="touch-target flex shrink-0">
                    <ToggleSwitch
                        class="ui-switch-sm"
                        :model-value="directs(each)"
                        :disabled="changing(each.sandbox.id)"
                        :aria-label="each.sandbox.name"
                        @update:model-value="change(each, $event)"
                    />
                </label>
            </li>
        </ul>
        <Notice v-if="notice" class="mt-3" :of="notice" />
        <button v-if="livesHere && !isAssistantAlone(route)" type="button" :class="ui.textButton({ size: `sm` }, `mt-2 self-start`)" data-reach-move @click="move">
            {{ t(`home.reach.move`) }}
        </button>
    </ResponsiveOverlay>
</template>
