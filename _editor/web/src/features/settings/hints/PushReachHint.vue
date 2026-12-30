<!-- WHAT RINGS WHILE AWAY, DRAWN: the three moments and what the picked choice does with each. -->
<script setup lang="ts">
import type { PushReach } from "@intentic/sandbox-contract/schemas/push";
import { Icon, type IconName } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { ARROW, BOX, BOX_FADED, BOX_GOOD, FIGURE } from "../../../components/explainerAtoms";
import HintCard from "../../../components/hint/HintCard.vue";

const { reach } = defineProps<{ reach: PushReach }>();

const t = useT();

const title = computed(() =>
    t(
        reach === `all`
            ? `settings.settingsNotifications.reachAllLine`
            : reach === `smart`
              ? `settings.settingsNotifications.reachSmartLine`
              : `settings.settingsNotifications.reachAsksLine`,
    ),
);

interface OutcomeItem {
    readonly key: string;
    readonly icon: IconName;
    readonly event: string;
    readonly resultIcon: IconName;
    readonly result: string;
    readonly look: string;
    readonly iconClass: string;
}

const rows = computed<readonly OutcomeItem[]>(() => {
    const rings = { resultIcon: `bell` as const, result: t(`settings.hint.reach.rings`), look: BOX_GOOD, iconClass: `` };
    const quiet = { resultIcon: `inbox` as const, result: t(`settings.hint.reach.quiet`), look: BOX, iconClass: `text-subtle` };
    const notSent = { resultIcon: `volume-off` as const, result: t(`settings.hint.reach.notSent`), look: BOX_FADED, iconClass: `` };

    return [
        { key: `asks`, icon: `exclamation-circle`, event: t(`settings.hint.reach.needsYou`), ...rings },
        {
            key: `turn`,
            icon: `check-circle`,
            event: t(`settings.hint.reach.chatDone`),
            ...(reach === `all` ? rings : reach === `smart` ? quiet : notSent),
        },
        {
            key: `all`,
            icon: `check-check`,
            event: t(`settings.hint.reach.allDone`),
            ...(reach === `asks` ? notSent : rings),
        },
    ];
});
</script>

<template>
    <HintCard :title="title">
        <figure :class="FIGURE">
            <div class="grid grid-cols-[auto_auto_1fr] items-center justify-items-start gap-x-1.5 gap-y-2">
                <template v-for="item in rows" :key="item.key">
                    <span :class="BOX"><Icon :name="item.icon" class="text-subtle" />{{ item.event }}</span>
                    <Icon name="arrow-right" :class="ARROW" aria-hidden="true" />
                    <span :class="item.look"><Icon :name="item.resultIcon" :class="item.iconClass" />{{ item.result }}</span>
                </template>
            </div>
        </figure>
    </HintCard>
</template>
