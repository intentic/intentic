<!-- The way to their own phone's rules for somebody who only has a home here: a quiet line under its chat, there while they carry one. -->
<script setup lang="ts">
import { Icon } from "@intentic/ui";
import { formatClock } from "@intentic/ui/format";
import { useNow } from "@intentic/ui/async";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { here, page } from "../../lib/routes/links";
import { usePhoneDoors } from "../../models/phone-rules/usePhoneRules";

const t = useT();
const phones = usePhoneDoors();
const now = useNow(true, 30_000);

const carried = computed(() => phones.value.filter((phone) => !phone.manages));
// Time given is the one thing worth reading before the page is opened.
const until = computed(() => {
    const given = carried.value.flatMap((phone) => phone.exceptions).filter((each) => each.until > now.value);
    return given.length === 0 ? undefined : Math.max(...given.map((each) => each.until));
});
</script>

<template>
    <RouterLink
        v-if="carried.length > 0"
        :to="here(page.phones(carried.length === 1 ? carried[0]!.phone : undefined))"
        class="touch-target inline-flex min-w-0 items-baseline gap-1.5 whitespace-nowrap text-muted transition-colors hover:text-content"
        data-carried-phone
    >
        <Icon name="mobile" />
        <span class="truncate">{{
            until === undefined ? t(`phoneRules.door.yours`) : t(`phoneRules.door.yoursUntil`, { until: formatClock(until) })
        }}</span>
        <Icon name="arrow-right" class="text-2xs" />
    </RouterLink>
</template>
