<!-- Why a phone cannot be held by whoever manages it: the agents of its user run commands here, with the way to where that is changed. -->
<script setup lang="ts">
import { ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { here, page } from "../../lib/routes/links";

const t = useT();
const { person } = defineProps<{ person: string }>();
</script>

<template>
    <span data-phone-exposed
        >{{ t(`phoneRules.manage.exposed`, { person }) }}
        <RouterLink :to="here(page.sandboxSettings(`access`, { query: { open: person } }))" :class="ui.textButton({ inline: true }, `whitespace-nowrap`)">{{
            t(`phoneRules.manage.openAccess`)
        }}</RouterLink></span
    >
</template>
