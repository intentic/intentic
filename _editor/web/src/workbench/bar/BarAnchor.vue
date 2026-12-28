<!-- WHERE SOMETHING ON THE BROWSER'S BAR STANDS OVER THIS PAGE: what it opens hangs from here, as if the control were on the
     page. Nothing is drawn; it is the page's top edge, as wide as what was pressed, and in the body, since a view's header or
     its lanes may be what `fixed` is measured from. -->
<script setup lang="ts">
import type { BrowserBarUnder } from "../../app/environments/presence/intenticBrowser";

const { under } = defineProps<{ under: BrowserBarUnder | undefined }>();
/** The anchor, for an overlay to hang from. */
const element = defineModel<HTMLElement>("element");
const hold = (at: unknown): void => {
    element.value = at instanceof HTMLElement ? at : undefined;
};
// Asked for by something else than a press there, it is at the end, where the page's part of the bar is.
const AT_THE_END: BrowserBarUnder = { from: 1, to: 1 };
const style = (at: BrowserBarUnder = AT_THE_END) => ({ left: `${at.from * 100}%`, width: `${(at.to - at.from) * 100}%` });
</script>

<template>
    <Teleport to="body">
        <span :ref="hold" class="pointer-events-none fixed top-0 h-0" :style="style(under)" data-bar-anchor aria-hidden="true"></span>
    </Teleport>
</template>
