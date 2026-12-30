<!-- A hairline either side of the word: two ways in are peers, not a list. -->
<script setup lang="ts">
import { useT } from "@intentic/ui/i18n";

const t = useT();
</script>

<template>
    <p class="my-4 flex w-full items-center gap-3 text-xs text-subtle" aria-hidden="true">
        <span class="h-px flex-1 bg-line-strong"></span>{{ t(`auth.login.or`) }}<span class="h-px flex-1 bg-line-strong"></span>
    </p>
</template>
