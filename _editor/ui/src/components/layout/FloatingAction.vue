<!-- A phone screen's one creating press, floating over its bottom-right corner where the thumb already is. -->
<script setup lang="ts">
import type { IconName } from "../../icons/iconSets.js";
import Button from "../primitives/Button.vue";
import Icon from "../primitives/Icon.vue";

// Pinned to the nearest positioned ancestor, so the screen that owns it decides where it floats: over its own scroller,
// never over the tab bar below. That screen leaves room at the end of its list for it (a `pb-24`), or the last row sits
// under the press. `data-lane-floor`: the app's notifications stand over it, never on it.
const { onClick } = defineProps<{
    /** The press's accessible name: the icon alone is drawn. */
    label: string;
    icon: IconName;
    disabled?: boolean;
    /** Passed directly to <Button> so returning a promise triggers Button's async press lock and spinner. */
    onClick?: (event: MouseEvent) => unknown;
}>();
</script>

<template>
    <!-- The position rides a wrapper, so PrimeVue's own button rules cannot override it. The wrapper is opaque, since the
         button's tier is a tint: floated over a list, the rows under it showed through the press. -->
    <!-- allow(drawn-roles): the ground a round press floats on, a shape no panel has -->
    <div data-lane-floor class="absolute bottom-4 right-4 z-10 rounded-full bg-card shadow-lg">
        <!-- allow(buttons): THE UPLOAD FAB, and the exception the vocabulary already names (see ui.ts). A floating
             action button is a 56px circle by definition — the size IS the affordance on a phone — so it is the one
             control in the app whose box is not a tier's. The same goes for `rounded`: a circle is what a floating
             action button is. Nothing else in the app may take this prop. -->
        <Button
            tier="accent"
            rounded
            class="h-14 w-14 px-0 py-0"
            :disabled="disabled"
            :aria-label="label"
            v-bind="onClick === undefined ? {} : { onClick }"
        >
            <Icon :name="icon" class="text-xl" />
        </Button>
    </div>
</template>
