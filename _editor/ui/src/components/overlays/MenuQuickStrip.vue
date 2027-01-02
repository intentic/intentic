<!-- The strip of a menu's leading verbs side by side (`quickRow` in menuModel.ts), each a glyph over its word. <ContextMenu>
     draws it as its first row and a panel that keeps a menu's verbs inside it (the chat switcher) draws the same one. -->
<script setup lang="ts">
import type { MenuItem } from "primevue/menuitem";
import type { IconName } from "../../icons/iconSets.js";
import Icon from "../primitives/Icon.vue";

const { lit = false, idPrefix = undefined } = defineProps<{
    presses: readonly MenuItem[];
    /** Whether the row is keyboard-lit: `active`'s button then wears the menu's lit wash. */
    lit?: boolean;
    /** Given by <ContextMenu>, whose `aria-activedescendant` names the button the keys stand on. */
    idPrefix?: string;
}>();
const active = defineModel<number>("active", { default: 0 });
const emit = defineEmits<{ run: [press: MenuItem, event: MouseEvent] }>();

// A strip's glyph shows what there is no room to write: its chord, and what the press comes to.
const quickTip = (press: MenuItem) =>
    press[`shortcut`] === undefined && press[`hint`] === undefined ? undefined : { title: String(press.label), keys: press[`shortcut`], note: press[`hint`] };
</script>

<template>
    <div data-menu-quick role="group" class="flex gap-0.5" @click.self.stop>
        <component
            :is="press.url === undefined ? `button` : `a`"
            v-for="(press, at) in presses"
            :key="String(press.label)"
            :type="press.url === undefined ? `button` : undefined"
            :href="press.url"
            :target="press.target"
            :role="`checked` in press ? `menuitemcheckbox` : `menuitem`"
            :aria-checked="`checked` in press ? Boolean(press[`checked`]) : undefined"
            :disabled="press.url === undefined ? press.disabled === true : undefined"
            :id="idPrefix === undefined ? undefined : `${idPrefix}-${at}`"
            :data-pc-section="at === active ? `itemlink` : undefined"
            tabindex="-1"
            class="ui-off flex max-w-24 min-w-12 flex-auto cursor-pointer flex-col items-center gap-1 rounded px-1 pt-1.5 pb-1 transition-colors hover:bg-(--ui-menu-lit)"
            :class="[
                press[`danger`] === true ? `text-danger` : press[`checked`] === true ? `text-link` : `text-content`,
                at === active && lit ? `bg-(--ui-menu-lit)` : ``,
            ]"
            v-tooltip.top="quickTip(press)"
            @mouseenter="active = at"
            @click="emit(`run`, press, $event)"
        >
            <Icon v-if="press.icon" :name="press.icon as IconName" class="text-base" />
            <span class="max-w-full truncate text-2xs" :class="press[`danger`] === true ? `` : `text-muted`">{{ press.label }}</span>
        </component>
    </div>
</template>
