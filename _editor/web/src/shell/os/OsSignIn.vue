<!-- THE BAR'S SIGN-IN (OsBar.vue `#signIn`, ShellDesktop.vue): signed out, the account's own place at the bar's right end,
     at the size of the avatar that takes it once signed in, so the bar keeps its height and the reader learns where the
     account lives. It is the one way on from an empty desktop, so it is lit: the brand's tint round the account's empty
     face, and a beacon on its corner saying "press here next". Its words are its tooltip and its name, not a label on
     the bar. (2026-12-05, the owner: a labelled accent button stood out of the bar's 30px, top and bottom.) -->
<script setup lang="ts">
import { Beacon } from "@intentic/ui";
import Icon from "@intentic/ui/icon";
import { useT } from "@intentic/ui/i18n";
import { RouterLink } from "vue-router";
import { HOME_PATH } from "../../lib/routes/firstScreens";
import { signInAt } from "../../lib/routes/signIn";

const t = useT();
</script>

<template>
    <span class="icon-rail-tile relative flex shrink-0 items-center justify-center rounded-md">
        <RouterLink
            :to="signInAt(HOME_PATH)"
            class="os-sign-in flex size-full items-center justify-center rounded-full border border-primary-500/60 bg-primary-500/15 text-link transition-colors hover:border-primary-500 hover:bg-primary-500/30"
            :aria-label="t(`home.firstRun.signIn`)"
            v-tooltip.bottom="t(`home.firstRun.signIn`)"
            data-os-sign-in
        >
            <Icon name="user" class="icon-rail-glyph" aria-hidden="true" />
        </RouterLink>
        <Beacon size="sm" class="os-sign-in-beacon absolute" />
    </span>
</template>

<style scoped>
.os-sign-in:focus-visible {
    outline: 2px solid var(--color-primary-500);
    outline-offset: 1px;
}

/* On the tile's upper right, its ring cut from the bar's shaded ground (OsBar.vue sets it for what the bar holds),
   not the page's: the bar is a shade deeper than the canvas the beacon's ring assumes. */
.os-sign-in-beacon {
    top: -1px;
    right: -1px;
    --ui-beacon-ring: var(--ui-tile-ground);
}
</style>
