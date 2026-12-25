<script setup lang="ts">
import { Icon, type IconName } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";

/* The top of the send's caret menu while the press waits for a spent allowance's reopen: the ways the words in the box go
   now instead. Send now anyway is then always first, since the reopen is the provider's estimate and the reader may know
   better (composerIntent.ts: a reading never decides whether a press goes); another account with room and the week's
   reset of the five-hour window follow where they exist (scheduledSend.ts). A press that goes anyway already (an account
   switched off) leaves only the other account. Each row is the send itself. */

const props = defineProps<{
    // Whether the press waits for the reopen, rather than going past a reading with nothing to wait for.
    waits: boolean;
    // Whether the box's words may go at all (composerSend's canSend).
    canSend: boolean;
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
    readonly note: string;
    readonly disabled: boolean;
}
const ways = computed((): readonly Way[] => [
    ...(props.waits
        ? [
              {
                  key: `now` as const,
                  icon: `send` as const,
                  label: t(`chat.composerIntent.sendNowAnyway`),
                  note: t(`chat.composerIntent.sendNowAnywayNote`),
                  disabled: !props.canSend,
              },
          ]
        : []),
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
        <p class="px-2.5 pt-1.5 pb-1 text-2xs font-medium text-subtle">{{ t(`chat.composerIntent.otherWays`) }}</p>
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
                <span class="text-2xs text-subtle">{{ way.note }}</span>
            </span>
        </button>
        <p v-if="note" class="px-2.5 py-1 text-2xs text-warning">{{ note }}</p>
    </div>
</template>
