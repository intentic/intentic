<!-- What a setting for games does, brings and takes (SettingHint.vue). -->
<script setup lang="ts">
import type { IconName } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import SettingHint from "./SettingHint.vue";

const t = useT();
const { of } = defineProps<{ of: keyof typeof ICONS }>();

const ICONS = {
    priority: [`cpu`, `box`],
    fullPower: [`bolt`, `volume-up`],
    boost: [`bolt`, `cpu`],
    splitLocks: [`gamepad`, `box`],
    hdmi: [`volume-up`, `bolt`],
    bluetooth: [`gamepad`, `battery`],
    ertm: [`gamepad`, `bluetooth`],
    adaptiveSync: [`desktop`, `eye`],
    tearing: [`clock`, `desktop`],
} as const satisfies Record<string, readonly [IconName, IconName]>;
</script>

<template>
    <SettingHint
        :does="t(`desktop.os.games.hint.${of}.does`)"
        :brings="t(`desktop.os.games.hint.${of}.brings`)"
        :takes="t(`desktop.os.games.hint.${of}.takes`)"
        :icons="ICONS[of]"
    />
</template>
