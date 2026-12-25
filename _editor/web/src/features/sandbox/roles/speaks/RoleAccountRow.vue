<!-- One account a role speaks through: whose it is, and, only where it cannot act, why and the press that ends it. -->
<script setup lang="ts">
import { Button, Icon, Row, StatusBadge, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { RouterLink } from "vue-router";
import { here, page } from "../../../../lib/routes/links";
import AccountMark from "./AccountMark.vue";
import type { AccountLine } from "./roleAccounts";

const { line, favicon, reading = false } = defineProps<{
    line: AccountLine;
    /** Its site's own icon, for a site with no brand mark here. */
    favicon?: string | undefined;
    /** The accounts are still being read, so an id with none beside it is not known to be gone. */
    reading?: boolean;
}>();
const emit = defineEmits<{ remove: []; signIn: [] }>();

const t = useT();

// What is done elsewhere: a browser put into the image on Environment, the owner's own browser paired on its connection.
const elsewhere = computed(() => {
    const platform = line.account?.platform;
    switch (line.trouble?.fix) {
        case `rebuild`:
            return { label: t(`sandbox.roleIdentity.rebuild`), to: here(page.sandboxSettings(`environment`)) };
        case `pair`:
            return { label: t(`ui.action.connect`), to: here(page.capabilities(platform, { query: { edit: line.id } })) };
        default:
            return undefined;
    }
});
</script>

<template>
    <Row lead="face" :title="line.name" :data-role-account="line.id">
        <template #lead="{ mark }"><AccountMark :line="line" :size="mark" :favicon="favicon" :reading="reading" /></template>
        <template v-if="line.trouble !== undefined || line.detail !== undefined" #description>
            <span class="flex min-w-0 items-baseline gap-x-3">
                <StatusBadge v-if="line.trouble !== undefined" size="xs" :variant="line.trouble.tone" :label="line.trouble.label" class="shrink-0" />
                <span v-if="line.detail !== undefined" v-tooltip.overflow="line.detail" class="truncate">{{ line.detail }}</span>
            </span>
        </template>
        <!-- Holds the line most accounts turn out to have, so the rows do not grow under a pointer when the answer lands. -->
        <template v-else-if="reading && line.account === undefined" #description>
            <span class="flex h-[1lh] items-center"><span class="skeleton block h-2.5 w-24" /></span>
        </template>
        <template #control>
            <Button v-if="line.trouble?.fix === `sign-in`" size="small" tier="boring" :label="t(`ui.action.signIn`)" @click="emit(`signIn`)" />
            <Button v-else-if="elsewhere !== undefined" :as="RouterLink" :to="elsewhere.to" size="small" tier="boring" :label="elsewhere.label" />
            <button
                v-tooltip.top="t(`ui.action.remove`)"
                type="button"
                :class="ui.iconButton({ tone: `danger` })"
                :aria-label="t(`sandbox.roleForm.stopSpeakingThrough`, { id: line.name })"
                @click="emit(`remove`)"
            >
                <Icon name="times" class="text-xs" />
            </button>
        </template>
    </Row>
</template>
