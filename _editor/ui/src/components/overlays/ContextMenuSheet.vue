<!-- <ContextMenu>'s model as a phone draws it: a <BottomSheet> of thumb-high rows, where a menu at the finger was a desktop's 28px ones. -->
<script setup lang="ts">
import type { MenuItem } from "primevue/menuitem";
import { computed, ref, watch } from "vue";
import type { IconName } from "../../icons/iconSets.js";
import { browserOwnsClick } from "../../lib/link.js";
import BottomSheet from "../layout/BottomSheet.vue";
import Icon from "../primitives/Icon.vue";
import { quickOf } from "./menuModel.js";
import SheetRow from "./SheetRow.vue";

const { model } = defineProps<{ model: MenuItem[]; header?: string | undefined }>();
const emit = defineEmits<{ hide: [] }>();
const open = defineModel<boolean>({ required: true });

// PrimeVue lets a label, a disabled and a visible be a function; a plain value is what the app writes.
const read = <V,>(value: V | (() => V) | undefined): V | undefined => (typeof value === `function` ? (value as () => V)() : value);

// The rows a finger has opened its way down to: a phone has no side for a submenu to open on, so it takes the sheet's place.
const trail = ref<MenuItem[]>([]);
const inside = computed(() => trail.value.at(-1));
watch(open, (now) => {
    if (now) {
        trail.value = [];
    }
});

const rows = computed(() => (inside.value?.items ?? model).filter((item) => read(item.visible) !== false));
// All or nothing, as in the menu: one glyph among the rows and every label stands past the same column.
const marked = computed(() => rows.value.some((item) => item[`icon`] !== undefined || `checked` in item));

// THE PRESS RUNS ONCE THE SHEET HAS GONE (ActionSheet.vue says why); `hide` after it, as the menu's own order is.
let chosen: { readonly item: MenuItem; readonly event: Event } | undefined;
const choose = (event: MouseEvent, item: MenuItem): void => {
    if (item.items !== undefined && item.items.length > 0) {
        trail.value = [...trail.value, item];
        return;
    }
    if (item.url !== undefined) {
        // A link with no command is the browser's; one with both navigates in-app, so its anchor must not reload.
        if (item.command === undefined || browserOwnsClick(event)) {
            open.value = false;
            return;
        }
        event.preventDefault();
    }
    chosen = { item, event };
    open.value = false;
};
const afterHide = (): void => {
    const press = chosen;
    chosen = undefined;
    press?.item.command?.({ originalEvent: press.event, item: press.item });
    emit(`hide`);
};
</script>

<template>
    <BottomSheet v-model="open" :header="inside === undefined ? header : undefined" @after-hide="afterHide">
        <div class="flex flex-col gap-0.5" role="menu" @click.stop>
            <slot v-if="inside === undefined" />
            <SheetRow
                v-if="inside !== undefined"
                icon="chevron-left"
                class="font-semibold"
                :label="read(inside.label) ?? ``"
                @click="trail = trail.slice(0, -1)"
            />
            <template v-for="(item, index) in rows" :key="index">
                <div v-if="item.separator" role="separator" class="mx-3 my-1 border-t border-line-subtle" />
                <!-- The verbs everything has, side by side under the thumb, as in the menu. -->
                <div v-else-if="quickOf(item)" role="group" class="flex gap-1.5 px-1 pb-1">
                    <component
                        :is="press.url === undefined ? `button` : `a`"
                        v-for="press in quickOf(item)"
                        :key="String(press.label)"
                        :type="press.url === undefined ? `button` : undefined"
                        :href="press.url"
                        :target="press.target"
                        :role="`checked` in press ? `menuitemcheckbox` : `menuitem`"
                        :aria-checked="`checked` in press ? press[`checked`] === true : undefined"
                        :disabled="press.url === undefined ? read(press.disabled) === true : undefined"
                        class="ui-off flex min-h-14 min-w-0 flex-1 basis-0 flex-col items-center justify-center gap-1 rounded-lg bg-content/5 px-1 py-2 transition-colors active:bg-overlay"
                        :class="press[`danger`] === true ? `text-danger` : press[`checked`] === true ? `text-link` : `text-content`"
                        @click="choose($event, press)"
                    >
                        <Icon v-if="press.icon" :name="press.icon as IconName" class="text-lg" />
                        <span class="max-w-full truncate text-xs">{{ read(press.label) }}</span>
                    </component>
                </div>
                <SheetRow
                    v-else
                    :label="read(item.label) ?? ``"
                    :icon="item.icon as IconName | undefined"
                    :note="item['hint']"
                    :danger="item['danger'] === true"
                    :disabled="read(item.disabled) === true"
                    :checked="`checked` in item ? item['checked'] === true : undefined"
                    :mark="marked"
                    :opens="(item.items?.length ?? 0) > 0"
                    :href="item.url"
                    :target="item.target"
                    @click="choose($event, item)"
                />
            </template>
        </div>
    </BottomSheet>
</template>
