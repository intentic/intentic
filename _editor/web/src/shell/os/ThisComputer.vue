<!-- THIS COMPUTER ON THE BAR OF INTENTIC OS'S SCREEN: a press or Super+0 opens it in a tab, which is come back to after
     (2026-12-26; until then it was the one place of that screen that was no tab). It stands first among the machine's own
     signs (shell/os/OsSigns.vue), drawn as one of them and lit while that tab is in front; pressed then, it goes back to the
     one that was in front before.
     (2026-12-25, the owner asked where it belongs; until then it was alone at the strip's left end, where a lone mark
     before the first tab says "all tabs" or "home" and not "the machine".) -->
<script setup lang="ts">
import { ui } from "@intentic/ui";
import Icon from "@intentic/ui/icon";
import { useT } from "@intentic/ui/i18n";
import { openDesktopLink } from "../../app/environments/desktop";

const { front } = defineProps<{ front: boolean }>();
const emit = defineEmits<{ leave: [] }>();

const t = useT();
const press = (): void => {
    if (front) {
        emit(`leave`);
    } else {
        openDesktopLink(`intentic://shell?open=device`);
    }
};
</script>

<template>
    <button
        type="button"
        data-place="this-computer"
        :class="
            ui.textButton(
                { tone: `quiet`, flush: true },
                `h-(--icon-rail-tile-size) shrink-0 rounded-md px-1.5 hover:bg-overlay`,
                front && `bg-overlay`,
            )
        "
        :aria-current="front ? `page` : undefined"
        :aria-label="t(`sandbox.sandboxSwitcher.thisComputer`)"
        v-tooltip.bottom="{ title: t(`sandbox.sandboxSwitcher.thisComputer`), note: t(`shell.os.shortcut`, { number: 0 }) }"
        @click="press"
    >
        <Icon name="desktop" class="text-sm" aria-hidden="true" />
    </button>
</template>
