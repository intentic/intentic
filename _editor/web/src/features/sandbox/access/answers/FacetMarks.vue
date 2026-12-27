<script lang="ts">
/** One mark in a facet's strip: a brand, an AI provider, a tool or a role, lit while the access reaches it. */
export interface FacetMark {
    readonly key: string;
    readonly name: string;
    readonly on: boolean;
    readonly brand?: { readonly art?: string | undefined; readonly logo?: string | undefined; readonly icon?: string | undefined } | undefined;
    readonly provider?: AgentProvider | undefined;
    readonly glyph?: IconName | undefined;
    readonly role?: Pick<Role, `id` | `label`> | undefined;
}
</script>

<script setup lang="ts">
import type { AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import type { Role } from "@intentic/sandbox-contract/schemas/roles";
import { BrandMark, type IconName, RoleFace, type Tip } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import ProviderLogo from "../../../../parts/providers/ProviderLogo.vue";

// WHAT ONE FACET OF AN ACCESS REACHES, AS A STRIP OF MARKS: everything there is of it in fixed places, lit where it
// reaches and faint where it does not, as the access map draws a computer's switches (AccessMapStrip.vue). A strip
// longer than `limit` leads with the lit ones, so what is granted is never behind the number.

const { marks, limit = 8 } = defineProps<{ marks: readonly FacetMark[]; limit?: number }>();
const t = useT();

const shown = computed(() =>
    marks.length <= limit ? marks : [...marks.filter((mark) => mark.on), ...marks.filter((mark) => !mark.on)].slice(0, limit),
);
const tip = (mark: FacetMark): Tip => ({
    title: mark.name,
    tone: mark.on ? `success` : undefined,
    note: mark.on ? undefined : t(`sandbox.roleAccess.withheld`),
});
</script>

<template>
    <span class="flex items-center gap-1.5" aria-hidden="true" data-facet-marks>
        <span
            v-for="mark in shown"
            :key="mark.key"
            v-tooltip.top="tip(mark)"
            class="flex shrink-0 items-center justify-center text-base transition-opacity"
            :class="mark.on ? `text-content` : `text-subtle opacity-35`"
            :data-mark="mark.key"
            :data-on="mark.on"
        >
            <Icon v-if="mark.glyph !== undefined" :name="mark.glyph" />
            <RoleFace v-else-if="mark.role !== undefined" :role="mark.role" :size="20" />
            <ProviderLogo v-else-if="mark.provider !== undefined" :provider="mark.provider" />
            <BrandMark
                v-else
                :size="20"
                :name="mark.name"
                :art="mark.brand?.art"
                :logo="mark.brand?.logo"
                :icon="mark.brand?.icon"
                :class="mark.on ? `` : `grayscale`"
            />
        </span>
        <span v-if="marks.length > shown.length" class="text-2xs tabular-nums text-subtle">+{{ marks.length - shown.length }}</span>
    </span>
</template>
