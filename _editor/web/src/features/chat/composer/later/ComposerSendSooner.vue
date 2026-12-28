<script setup lang="ts">
import { Icon, type IconName } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";

/* The top of the send's caret menu: words that came back with their time go now (sendCaret.ts), and around a spent
   allowance, what makes room now (scheduledSend.ts): another account that has some, and the week's reset of the five-hour
   window. Each row is the send itself. Trying the spent account all the same was a row here too, first of them; the owner
   never used it (2026-12-27). */

const props = defineProps<{
    // Whether the box's words may go at all (composerSend's canSend).
    canSend: boolean;
    // The press is a time the words came back with, so sending them now is a way of its own.
    sendsNow: boolean;
    // Another connected account with room, by its name; undefined where there is none.
    fallbackName?: string | undefined;
    canReset: boolean;
    resetting: boolean;
    // Why the last reset didn't open the window.
    note?: string | undefined;
}>();
const emit = defineEmits<{ now: []; fallback: []; reset: [] }>();

const t = useT();

interface Way {
    readonly key: `now` | `fallback` | `reset`;
    readonly icon: IconName;
    readonly label: string;
    readonly note?: string;
    readonly disabled: boolean;
}
const ways = computed((): readonly Way[] => [
    ...(props.sendsNow ? [{ key: `now` as const, icon: `send` as const, label: t(`chat.chatQueue.sendNow`), disabled: !props.canSend }] : []),
    ...(props.fallbackName === undefined
        ? []
        : [
              {
                  key: `fallback` as const,
                  icon: `user` as const,
                  label: t(`chat.composerIntent.sendNowOn`, { account: props.fallbackName }),
                  note: t(`chat.composerIntent.sendNowOnNote`),
                  disabled: !props.canSend,
              },
          ]),
    ...(props.canReset
        ? [
              {
                  key: `reset` as const,
                  icon: `refresh` as const,
                  label: t(`chat.composerIntent.resetAndSend`),
                  note: t(`chat.composerIntent.resetAndSendNote`),
                  disabled: !props.canSend || props.resetting,
              },
          ]
        : []),
]);
const press = (key: Way["key"]): void => {
    if (key === `now`) {
        emit(`now`);
    } else if (key === `fallback`) {
        emit(`fallback`);
    } else {
        emit(`reset`);
    }
};
</script>

<template>
    <div class="flex flex-col p-1">
        <p v-if="fallbackName !== undefined || canReset" class="px-2.5 pt-1.5 pb-1 text-2xs font-medium text-subtle">{{ t(`chat.composerIntent.otherWays`) }}</p>
        <button
            v-for="way in ways"
            :key="way.key"
            type="button"
            class="ui-row-select flex items-start gap-2 rounded-lg px-2.5 py-1.5 text-left max-md:py-3 text-sm md:text-xs"
            :disabled="way.disabled"
            :data-send-sooner="way.key"
            @click="press(way.key)"
        >
            <Icon :name="way.icon" class="shrink-0 text-xs text-subtle" />
            <span class="flex min-w-0 flex-col">
                <span class="truncate text-sm text-content md:text-xs">{{ way.label }}</span>
                <span v-if="way.note" class="text-2xs text-subtle">{{ way.note }}</span>
            </span>
        </button>
        <p v-if="note" class="px-2.5 py-1 text-2xs text-warning">{{ note }}</p>
    </div>
</template>
