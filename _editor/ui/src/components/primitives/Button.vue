<!-- The app's action button, drawn in one of four tiers (button.ts), plus automatic press-locking when the `@click` handler returns a promise that outlives a beat. -->
<script setup lang="ts">
import { type Component, computed, useAttrs, useSlots } from "vue";
import Icon from "./Icon.vue";
import PrimeButton from "./PrimeButton.vue";
import { type ButtonTier, type ButtonTone, primeLook } from "./button.js";
import { isOn, ownClasses, ownLook, readProps, sideOf, wordOf } from "./ownProps.js";
import { RIPPLE_STYLE, ripple } from "./ripple.js";
import { usePress } from "../../lib/pressLock.js";

// IT DRAWS ITS OWN ELEMENT, in PrimeVue's classes (`.p-button`, whose sheet plugin.ts loads and primeng.css dresses), and
// not PrimeVue's component. That one cost ~250µs of script to mount and ~40 to take away, six times the whole <Row> it
// sits in, on every row of every list: 150 rows with a button each spent more on the buttons than on all the rest
// (production build, 2026-12-22). Drawn here it is a tenth of that.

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
// those are its look, exactly as PrimeVue read them. A tier or a tone named here owns them instead.
const lookOf = (own: Readonly<Record<string, unknown>>): ReturnType<typeof ownLook> =>
    tier !== undefined || tone !== undefined || gilded || thumb ? primeLook({ tier, tone, gilded, thumb }) : ownLook(own);
const drawn = computed(() => {
    const { class: given, style, onMousedown, onClick, disabled, ...passed } = attrs;
    const read = readProps(passed);
    if (read === undefined) {
        return undefined;
    }
    const { own, rest } = read;
    const look = lookOf(own);
    const label = wordOf(own[`label`]);
    const icon = wordOf(own[`icon`]);
    const loading = isOn(own[`loading`]) || working.value;
    const held = isOn(disabled) || loading || locked.value;
    const as = (own[`as`] ?? `button`) as string | Component;
    const native = as === `button` || as === `BUTTON`;
    const glyph = icon !== undefined || slots[`icon`] !== undefined;
    return {
        as: native ? `button` : as,
        label,
        icon,
        // The name the slot's own glyph is dressed by: which side of the words it stands.
        iconClass: [`p-button-icon`, label !== undefined && `p-button-icon-${sideOf(own)}`],
        iconOwnClass: own[`iconClass`],
        loading,
        bound: {
            "aria-label": label,
            ...(native ? { type: `button` } : {}),
            ...rest,
            // A link has no `disabled`; it carries the word only while it is held, for the styles that read it.
            disabled: native ? held : held || undefined,
            "aria-busy": loading || undefined,
            class: [
                `p-button p-component`,
                look.severity && `p-button-${look.severity}`,
                look.text && `p-button-text`,
                ...ownClasses(own, { label, glyph, loading }),
                slots[`default`] !== undefined && `relative`,
                look.class,
                given,
            ],
            style: style === undefined ? RIPPLE_STYLE : [style, RIPPLE_STYLE],
            onMousedown: onMousedown === undefined ? ripple : [ripple, onMousedown].flat(),
            onClick: (event: Event) => press(onClick, event),
        } as Record<string, unknown>,
    };
});
</script>

<template>
    <PrimeButton v-if="drawn === undefined" :tier="tier" :tone="tone" :gilded="gilded" :thumb="thumb" v-bind="$attrs">
        <template v-for="(_slot, name) in $slots" #[name]="slotProps" :key="name"><slot :name="name" v-bind="slotProps ?? {}" /></template>
    </PrimeButton>
    <component :is="drawn.as" v-else v-bind="drawn.bound">
        <template v-if="$slots[`default`]">
            <!-- While the spinner shows: `visibility` hides the content so the button doesn't resize, and `display: contents` keeps
                 the children direct flex items. Only for that wait, so a button at rest holds its content and nothing else. -->
            <template v-if="drawn.loading">
                <span class="contents invisible"><slot /></span>
                <!-- Absolutely centred over the button (its 1em box, `m-auto` between `inset-0`) so the hidden content keeps its width; `ui-press-spinner` is now only the press-lock tests' hook, not a style. -->
                <Icon name="spinner" spin class="ui-press-spinner absolute inset-0 m-auto" />
            </template>
            <slot v-else />
        </template>
        <template v-else>
            <slot v-if="drawn.loading" name="loadingicon"><Icon name="spinner" spin /></slot>
            <slot v-else name="icon" :class="drawn.iconClass"
                ><span v-if="drawn.icon" :class="[drawn.iconClass, drawn.icon, drawn.iconOwnClass]"></span
            ></slot>
            <span v-if="drawn.label" class="p-button-label">{{ drawn.label }}</span>
        </template>
    </component>
</template>
