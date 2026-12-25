<script lang="ts">
import type { Role } from "@intentic/sandbox-contract/schemas/roles";

/** Someone who holds an access or talks to a role: a person by their address, a bot by its name, a role by its card. */
export type Holder =
    | { readonly kind: `person`; readonly key: string; readonly name: string }
    | { readonly kind: `bot`; readonly key: string; readonly name: string }
    | { readonly kind: `role`; readonly key: string; readonly name: string; readonly role: Pick<Role, `id` | `label`> };
</script>

<script setup lang="ts">
import { Avatar, basePx, RoleFace } from "@intentic/ui";
import { computed } from "vue";
import { identityHue } from "../../../../lib/identityHue";

// THE FACES BEHIND AN ACCESS, overlapped in one short stack: who a role answers to, or who else a change reaches. Each
// face names itself on hover; past `limit` the rest is a number.

const { holders, size = 22, limit = 5 } = defineProps<{ holders: readonly Holder[]; size?: number; limit?: number }>();

// One face over the limit takes the number's place rather than standing behind a "+1".
const shown = computed(() => (holders.length <= limit + 1 ? holders : holders.slice(0, limit)));
const rest = computed(() => holders.slice(shown.value.length));
const names = computed(() => holders.map((holder) => holder.name).join(`, `));
</script>

<template>
    <span v-if="holders.length > 0" role="img" :aria-label="names" class="flex shrink-0 items-center gap-1.5">
        <span class="flex items-center -space-x-0.5">
            <span v-for="holder in shown" :key="`${holder.kind}:${holder.key}`" v-tooltip.top="holder.name" class="flex shrink-0">
                <Avatar v-if="holder.kind === `person`" :size="size" :name="holder.name" :hue="identityHue(holder.key)" :ring="1.5" />
                <RoleFace v-else-if="holder.kind === `role`" :role="holder.role" :size="size" />
                <span
                    v-else
                    class="flex items-center justify-center rounded-full border border-line bg-canvas text-muted"
                    :style="{ width: basePx(size), height: basePx(size), fontSize: basePx(size * 0.55) }"
                    ><Icon name="robot"
                /></span>
            </span>
        </span>
        <span v-if="rest.length > 0" v-tooltip.top="rest.map((holder) => holder.name).join(`, `)" class="text-2xs tabular-nums text-muted"
            >+{{ rest.length }}</span
        >
    </span>
</template>
