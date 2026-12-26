<!-- A thing, in a rounded square (or, under `plain`, just its glyph): <Avatar>'s counterpart for non-people (capabilities, extensions, registry entries). -->
<script setup lang="ts">
import { computed, ref, shallowRef, watch } from "vue";
import { artSrc, type Brand, brandUrl, knownBrand, loadBrand } from "./brandMark.js";
import { brandPalette } from "../../lib/brandColor.js";
import { isIconName } from "../../icons/iconSets.js";
import { basePx } from "../../composables/useTextSize.js";
import { initialsOf } from "../../lib/format.js";
import Icon from "../primitives/Icon.vue";

const {
    size,
    name,
    art,
    logo,
    favicon,
    icon,
    tint,
    idle = false,
    flush = false,
    plain = false,
} = defineProps<{
    /** Pixels, like <Avatar>; under `flush` the box is the container's, and this only scales what's inside it. */
    size: number;
    /** The monogram tier: the one thing every caller can always supply. Not an accessible label. */
    name: string;
    /** The thing's own mark as a complete SVG document; anything not a drawable document falls to the tier below. */
    art?: string | undefined;
    /** A simple-icons slug; colour comes from the fetched brand, so a leftover `<slug>/<hex>` has its hex dropped. */
    logo?: string | undefined;
    /** The icon of the site the thing is on, as a data: URL the daemon fetched: for a thing with no brand here, over the glyph. */
    favicon?: string | undefined;
    /** A name from the app's icon set; an unknown one is expected and falls to the monogram, not a blank. */
    icon?: string | undefined;
    /** The brand's official colour (`#rrggbb`) for a glyph drawn from the app's own set (an OS mark, say): painted on
     *  the plate the fetched tier uses, in both schemes; under `plain`, the glyph alone wears it. A fetched brand wins. */
    tint?: string | undefined;
    /** Installed but switched off, listed but disabled: present, and not currently doing anything. */
    idle?: boolean;
    /** A band filling one edge, not a badge on the container: no rounding, no border, stretched to fit. */
    flush?: boolean;
    /** Just the glyph, in the text's neutral gray: no box, no border, no brand plate or colour. For quiet lists where the name carries the row. */
    plain?: boolean;
}>();

const artFailed = ref(false);
const faviconFailed = ref(false);
watch(
    () => art,
    () => {
        artFailed.value = false;
    },
);
watch(
    () => favicon,
    () => {
        faviconFailed.value = false;
    },
);

const drawing = computed(() => (artFailed.value ? undefined : artSrc(art)));
const usableFavicon = computed(() => (faviconFailed.value ? undefined : favicon));
const glyph = computed(() => (icon !== undefined && isIconName(icon) ? icon : undefined));
const initials = computed(() => initialsOf(name));
const initialsPx = computed(() => Math.min(Math.max(7, size * 0.375), Math.max(5, (size - 2) * 0.5)));

// Skips the fetch once art has won, so an unpainted mark doesn't still tell a CDN who's looking.
const logoUrl = computed(() => (drawing.value === undefined ? brandUrl(logo) : undefined));

// Undefined means not-this-tier (in flight or no brand); the tier underneath stays painted until one arrives.
const brand = shallowRef<Brand>();
watch(
    logoUrl,
    (url) => {
        // One already loaded is drawn at once. A recycled row can re-point mid-mount; the tier underneath returns until the
        // new slug's load answers.
        brand.value = knownBrand(url);
        if (url === undefined || brand.value !== undefined) {
            return;
        }
        void loadBrand(url).then((resolved) => {
            // Guards a re-point mid-flight: a late answer must not paint over the slug that's current now.
            if (logoUrl.value === url) {
                brand.value = resolved;
            }
        });
    },
    { immediate: true },
);

// A local glyph in its brand's colours: the same four-colour placement a fetched mark gets, with no fetch behind it.
const tinted = computed(() => (glyph.value === undefined || tint === undefined ? undefined : brandPalette(tint)));
// Whichever tier is painting decides the colours; a fetched brand outranks a tint.
const palette = computed(() => brand.value?.palette ?? (drawing.value === undefined ? tinted.value : undefined));
</script>

<template>
    <span
        class="relative flex shrink-0 items-center justify-center overflow-hidden transition-opacity"
        :class="[
            idle ? `opacity-50 grayscale` : ``,
            // Both belong to the badge shape only: a flush mark is inside a border that is already drawn.
            plain ? (drawing === undefined ? `` : size >= 28 ? `rounded-lg` : `rounded-md`) : flush ? `` : [`border border-line`, size >= 28 ? `rounded-lg` : `rounded-md`],
            /* Two independent questions, and they stay independent: `flush` decides the OUTLINE (whose border and whose corners). */
            drawing !== undefined ? `` : plain ? (brand === undefined && tinted !== undefined ? `` : `text-muted`) : palette === undefined ? `bg-content/5 text-muted` : `brand-plate`,
        ]"
        :style="{
            // Stretched to the container and held square, rather than sized here: the height belongs to
            // whatever sits beside it, and that is in rem, so a pixel written here would be right at one
            // browser font size and wrong at every other.
            // The height is written as 100% rather than left to the stretch: WebKit (WebKitGTK is the desktop
            // app's webview on Linux, and so Intentic OS's whole screen) sizes a flex item's width from its
            // content before it stretches it, so the ratio never sees the row's height and the band shrinks to its
            // glyph, or to nothing behind a logo, which is out of flow. Chromium carries the stretched height
            // through the ratio either way, so only WebKit needs this.
            ...(flush ? { width: `auto`, height: `100%`, aspectRatio: `1` } : { width: basePx(size), height: basePx(size) }),
            ...(palette === undefined
                ? {}
                : {
                      // Declared once here and inherited by the mark below. Both schemes, because which one is
                      // wanted is a fact about the page, not about the brand: the CSS at the foot picks.
                      '--brand-plate-light': palette.plateLight,
                      '--brand-plate-dark': palette.plateDark,
                      '--brand-mark-light': palette.markLight,
                      '--brand-mark-dark': palette.markDark,
                  }),
        }"
        aria-hidden="true"
    >
        <!-- `object-cover`, not `contain`: this is a tile, not a framed picture, so it should meet the rounded corners like an app icon.
             Out of flow, so it fills the box without sizing it: in flow, a flush mark (whose size comes from the row it stretches
             along) takes the drawing's own pixel size instead, and a 512px SVG turns a tile's band into a giant square. -->
        <img
            v-if="drawing !== undefined"
            :src="drawing"
            alt=""
            class="absolute inset-0 h-full w-full object-cover"
            draggable="false"
            @error="artFailed = true"
        />
        <!-- Whole, at the size a brand's glyph takes: a site draws its icon for a browser's tab, in its own colours and shape. -->
        <img
            v-else-if="brand === undefined && usableFavicon !== undefined"
            :src="usableFavicon"
            alt=""
            class="rounded-md object-contain"
            :style="{ width: basePx(size * 0.625), height: basePx(size * 0.625) }"
            draggable="false"
            @error="faviconFailed = true"
        />
        <template v-else-if="brand === undefined">
            <Icon
                v-if="glyph !== undefined"
                :name="glyph"
                :class="tinted === undefined ? undefined : `brand-ink`"
                :style="{ fontSize: basePx(size * (plain ? 0.625 : 0.5)) }"
            />
            <span v-else-if="initials !== undefined" class="font-semibold leading-none" :style="{ fontSize: basePx(initialsPx) }">
                {{ initials }}
            </span>
        </template>
        <!-- The fetched SVG is masked with the configured brand colour. -->
        <span
            v-else
            class="absolute"
            :class="plain ? `bg-current` : `brand-mark`"
            :style="{
                width: basePx(size * 0.625),
                height: basePx(size * 0.625),
                // Prefixed as well as not: unprefixed `mask` is recent in Safari, and where it is not understood
                // the element keeps its background and paints a filled square: the one failure here that looks
                // like a bug rather than like a fallback.
                WebkitMaskImage: brand.mask,
                WebkitMaskSize: `contain`,
                WebkitMaskPosition: `center`,
                WebkitMaskRepeat: `no-repeat`,
                maskImage: brand.mask,
                maskSize: `contain`,
                maskPosition: `center`,
                maskRepeat: `no-repeat`,
            }"
        />
    </span>
</template>

<!-- Colours key off `[data-mode]`, the same switch as Shiki's code-block colours, so a theme flip repaints two custom properties instead of refetching. -->
<style scoped>
.brand-plate {
    background-color: var(--brand-plate-light);
}
.brand-mark {
    background-color: var(--brand-mark-light);
}
[data-mode="dark"] .brand-plate {
    background-color: var(--brand-plate-dark);
}
[data-mode="dark"] .brand-mark {
    background-color: var(--brand-mark-dark);
}
.brand-ink {
    color: var(--brand-mark-light);
}
[data-mode="dark"] .brand-ink {
    color: var(--brand-mark-dark);
}
</style>
