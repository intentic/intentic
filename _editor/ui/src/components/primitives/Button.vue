<!-- The app's action button: PrimeVue's, drawn in one of four tiers (button.ts), plus automatic press-locking when the `@click` handler returns a promise that outlives a beat. -->
<script setup lang="ts">
import PrimeButton from "primevue/button";
import { Comment, computed, Fragment, Text, useAttrs, useSlots, type VNode } from "vue";
import Icon from "./Icon.vue";
import { type ButtonTier, type ButtonTone, primeLook } from "./button.js";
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

// `disabled` carries the instant lock (and PrimeVue's own dimming); `loading` carries the drawn wait.
const held = computed(() => attrs[`disabled`] === true || attrs[`disabled`] === `` || locked.value);
const shown = computed(() => attrs[`loading`] === true || working.value);

// Slots pass through except `default` (wrapped for the spinner) and `loadingicon` (defaults to our own glyph). Read while
// rendering, never cached: slots are not reactive, so a computed would keep the first render's set and drop a slot a
// caller adds later (an `#icon` that appears once a change needs a passkey).
const OWN = new Set([`default`, `loadingicon`]);
const wrapped = (): boolean => slots[`default`] !== undefined;
const forwarded = (): string[] => Object.keys(slots).filter((name) => !OWN.has(name));
const ownSpinner = (): boolean => slots[`loadingicon`] === undefined;

// A label of glyphs and words alone (`<Icon name="check" />Approve`) is set as one baseline row, so each glyph centres on
// the capitals from the baseline the words are painted on (utilities.css, "GLYPHS BESIDE WORDS"). The button's own row
// centres its items on their boxes, which left every such glyph about a pixel low at the 110% base. Anything else a
// caller puts in (a count, a face, a span of its own) keeps that centred row: a baseline row would stand a face on the
// words' baseline. Read while rendering, like the slots above.
const glyphsAndWords = (nodes: readonly VNode[], found: { glyph: boolean; words: boolean }): boolean =>
    nodes.every((node) => {
        if (node.type === Comment) {
            return true;
        }
        if (node.type === Text) {
            found.words ||= String(node.children).trim() !== ``;
            return true;
        }
        if (node.type === Fragment && Array.isArray(node.children)) {
            return glyphsAndWords(node.children as VNode[], found);
        }
        found.glyph ||= node.type === Icon;
        return node.type === Icon;
    });
const setsAsLine = (): boolean => {
    const found = { glyph: false, words: false };
    return glyphsAndWords(slots[`default`]?.() ?? [], found) && found.glyph && found.words;
};
</script>

<template>
    <PrimeButton
        v-bind="passthrough"
        :disabled="held"
        :loading="shown"
        :aria-busy="shown || undefined"
        :class="wrapped() ? `relative` : ``"
        @click="press(listener, $event)"
    >
        <template v-for="name in forwarded()" #[name]="slotProps" :key="name"><slot :name="name" v-bind="slotProps ?? {}" /></template>
        <template v-if="ownSpinner()" #loadingicon><Icon name="spinner" spin /></template>
        <template v-else #loadingicon="slotProps"><slot name="loadingicon" v-bind="slotProps ?? {}" /></template>
        <template v-if="wrapped()" #default>
            <!-- While the spinner shows: `visibility` hides the content so the button doesn't resize, and `display: contents` keeps
                 the children direct flex items. Only for that wait, so a button at rest holds its content and nothing else. -->
            <template v-if="shown">
                <span class="contents invisible"><slot /></span>
                <!-- Absolutely centred over the button (its 1em box, `m-auto` between `inset-0`) so the hidden content keeps its width; `ui-press-spinner` is now only the press-lock tests' hook, not a style. -->
                <Icon name="spinner" spin class="ui-press-spinner absolute inset-0 m-auto" />
            </template>
            <span v-else-if="setsAsLine()" class="ui-button-line items-baseline"><slot /></span>
            <slot v-else />
        </template>
    </PrimeButton>
</template>
