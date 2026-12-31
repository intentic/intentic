<!-- What somebody wrote on the forge, as the document they wrote: whole up to a screenful, a longer one folded under a fade. -->
<script setup lang="ts">
import { Icon, Markdown, ui } from "@intentic/extension-ui";
import { computed, onScopeDispose, ref, watch } from "vue";
import { forgeMarkup } from "./forgeMarkup";
import { t } from "./i18n.js";

const { source, page, pictures } = defineProps<{
    source: string;
    /** The item's page on the forge, which its links are relative to. */
    page: string;
    /** Whether its writer is known to the project, so its pictures are drawn. */
    pictures: boolean;
}>();

const decorate = computed(() => forgeMarkup({ page, pictures, pictureWord: t(`evidence.picture`) }));

// How tall it stands folded (the box's `max-h-80`), and how much has to be out of sight before folding is worth a press:
// a fold that hides two lines costs more than it saves. Measured, since a picture or a closed <details> says nothing of
// its height in the source.
const FOLDED_REM = 20;
const WORTH_REM = 8;
const FADE = { maskImage: `linear-gradient(to bottom, black calc(100% - 4rem), transparent)` };
const words = ref<HTMLElement>();
const long = ref(false);
const expanded = ref(false);
let sized: ResizeObserver | undefined;
watch(words, (element) => {
    sized?.disconnect();
    const view = element?.ownerDocument.defaultView;
    if (element === undefined || view === null || view === undefined) {
        return;
    }
    sized = new view.ResizeObserver(() => {
        const rem = Number.parseFloat(view.getComputedStyle(element.ownerDocument.documentElement).fontSize);
        long.value = element.offsetHeight > (FOLDED_REM + WORTH_REM) * rem;
    });
    sized.observe(element);
});
onScopeDispose(() => sized?.disconnect());
const folded = computed(() => long.value && !expanded.value);
</script>

<template>
    <div class="max-w-read">
        <!-- The fade is what says "there is more": a hard cut mid-sentence reads as a rendering bug. A mask, not a wash of the
             surface's colour, which an open row does not share with its card. -->
        <div :class="folded ? `max-h-80 overflow-hidden` : ``" :style="folded ? FADE : undefined">
            <div ref="words">
                <Markdown :source="source" :decorate="decorate" class="wrap-anywhere" style="--prose-lead: 1.6" />
            </div>
        </div>
        <button v-if="long" type="button" :class="ui.textButton({ tone: `quiet` }, `mt-1`)" :aria-expanded="expanded" @click="expanded = !expanded">
            {{ expanded ? t(`evidence.showLess`) : t(`evidence.showAll`) }}
            <Icon :name="expanded ? `chevron-up` : `chevron-down`" class="text-2xs" />
        </button>
    </div>
</template>
