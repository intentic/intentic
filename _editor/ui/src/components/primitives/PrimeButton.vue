<!-- PrimeVue's own button behind the kit's press lock, for the few of its props <Button> does not draw itself (a badge, `asChild`, `pt`): an extension installed from elsewhere may still name them. -->
<script setup lang="ts">
import PrimeButton from "primevue/button";
import { computed, useAttrs, useSlots } from "vue";
import Icon from "./Icon.vue";
import { type ButtonTier, type ButtonTone, primeLook } from "./button.js";
import { isOn } from "./ownProps.js";
import { usePress } from "../../lib/pressLock.js";

defineOptions({ inheritAttrs: false });

const {
    tier,
    tone,
    gilded = false,
    thumb = false,
} = defineProps<{
    /** What the button IS (button.ts): `quiet` leaves, `accent` completes the surface's task, `boring` is every other
     *  tool, `loud` the page's one paid step. Named at every call site; left out, it is accent for old extensions. */
    tier?: ButtonTier;
    /** A colour laid on the tier: a destructive accent button, a quiet button in the brand colour. */
    tone?: ButtonTone;
    /** The loud tier cast in the house gold, for the one action that moves the workspace up a version. */
    gilded?: boolean;
    /** A compact button a thumb has to find: 44px tall under a coarse pointer. */
    thumb?: boolean;
}>();

const attrs = useAttrs();
const slots = useSlots();
const { locked, working, press } = usePress();

// No look named at all is an installed extension's button, built before tiers existed and still passing `severity`/`text`:
// PrimeVue's own props pass through untouched, exactly as they did. A tier or a tone named here owns them instead.
const named = computed(() => tier !== undefined || tone !== undefined || gilded || thumb);
const look = computed(() => primeLook({ tier, tone, gilded, thumb }));

// `onClick` is handled here and must not be forwarded, or PrimeVue would bind it twice and double every press.
const passthrough = computed(() => {
    const { onClick: _click, disabled: _disabled, loading: _loading, ...rest } = attrs;
    if (!named.value) {
        return rest;
    }
    const { severity: _severity, text: _text, class: own, ...kept } = rest;
    return { ...kept, severity: look.value.severity, text: look.value.text, class: [look.value.class, own] };
});
const listener = computed(() => attrs[`onClick`]);

// `disabled` carries the instant lock (and PrimeVue's own dimming, including while `loading`); `loading` carries the drawn wait.
const shown = computed(() => isOn(attrs[`loading`]) || working.value);
const held = computed(() => isOn(attrs[`disabled`]) || shown.value || locked.value);
const asChild = computed(() => isOn(attrs[`asChild`]) || isOn(attrs[`as-child`]));

// Slots pass through except `default` (wrapped for the spinner, except under `asChild` where the child owns the root)
// and `loadingicon` (defaults to our own glyph unless a caller supplied `loadingIcon` prop or `#loadingicon` slot).
// Read while rendering, never cached: slots are not reactive, so a computed would keep the first render's set and drop
// a slot a caller adds later (an `#icon` that appears once a change needs a passkey).
const OWN = new Set([`default`, `loadingicon`]);
const wrapped = (): boolean => slots[`default`] !== undefined;
const forwarded = (): string[] => Object.keys(slots).filter((name) => !OWN.has(name));
const ownSpinner = (): boolean =>
    slots[`loadingicon`] === undefined && attrs[`loadingIcon`] === undefined && attrs[`loading-icon`] === undefined;
</script>

<template>
    <PrimeButton
        v-bind="passthrough"
        :disabled="held"
        :loading="shown"
        :aria-busy="shown || undefined"
        :class="wrapped() && !asChild ? `relative` : ``"
        @click="press(listener, $event)"
    >
        <template v-for="name in forwarded()" #[name]="slotProps" :key="name"><slot :name="name" v-bind="slotProps ?? {}" /></template>
        <template v-if="ownSpinner()" #loadingicon><Icon name="spinner" spin /></template>
        <template v-else-if="slots[`loadingicon`]" #loadingicon="slotProps"><slot name="loadingicon" v-bind="slotProps ?? {}" /></template>
        <template v-if="wrapped()" #default="slotProps">
            <slot v-if="asChild" v-bind="slotProps ?? {}" :on-click="(event: Event) => press(listener, event)" />
            <!-- While the spinner shows: `visibility` hides the content so the button doesn't resize, and `display: contents` keeps
                 the children direct flex items. Only for that wait, so a button at rest holds its content and nothing else. -->
            <template v-else-if="shown">
                <span class="contents invisible"><slot v-bind="slotProps ?? {}" /></span>
                <!-- Absolutely centred over the button (its 1em box, `m-auto` between `inset-0`) so the hidden content keeps its width; `ui-press-spinner` is now only the press-lock tests' hook, not a style. -->
                <Icon name="spinner" spin class="ui-press-spinner absolute inset-0 m-auto" />
            </template>
            <slot v-else v-bind="slotProps ?? {}" />
        </template>
    </PrimeButton>
</template>
