<!-- What an app needs, thing by thing, for its reader to allow before it starts (document-app.ts). Nothing else is ever asked,
     and what is left out here it is refused. -->
<script setup lang="ts">
import { type AppNeed, needKey } from "@intentic/sandbox-contract/text/document-app";
import { Button, Checkbox, Icon } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";

const { needs, offered } = defineProps<{
    needs: readonly AppNeed[];
    /** The ones ticked as it opens. */
    offered: readonly AppNeed[];
}>();
const emit = defineEmits<{ allow: [needs: readonly AppNeed[]] }>();

const t = useT();
const chosen = ref(offered.map(needKey));
const rows = computed(() =>
    needs.map((need) => {
        const key = needKey(need);
        if (`read` in need) {
            return { key, icon: `file`, words: t(`chat.documents.app.read`, { path: need.read }) } as const;
        }
        return `write` in need
            ? ({ key, icon: `pencil`, words: t(`chat.documents.app.write`, { path: need.write }) } as const)
            : ({ key, icon: `globe`, words: t(`chat.documents.app.site`, { site: need.site }) } as const);
    }),
);
</script>

<template>
    <form
        class="flex flex-col items-start gap-2 text-xs"
        @submit.prevent="
            emit(
                `allow`,
                needs.filter((need) => chosen.includes(needKey(need))),
            )
        "
    >
        <p class="text-muted">{{ t(`chat.documents.app.asks`) }}</p>
        <label v-for="row in rows" :key="row.key" class="flex cursor-pointer items-center gap-2">
            <Checkbox v-model="chosen" :value="row.key" size="small" />
            <Icon :name="row.icon" class="text-subtle" />
            <span class="wrap-anywhere">{{ row.words }}</span>
        </label>
        <Button type="submit" tier="accent" size="small" :label="t(`chat.documents.app.start`)" class="mt-1" />
    </form>
</template>
