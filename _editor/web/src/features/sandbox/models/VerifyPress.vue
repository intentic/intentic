<!-- The way to the provider's page where an account's owner verifies it. A link, so it opens beside this page however the
     reader opens links (a background tab for each of several, another window), and never held: a page left half done is
     one press from open again. Bright only until it was opened, so what is still to start stands out in a list. -->
<script setup lang="ts">
import { Button, Icon } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import type { VerificationPhase } from "./verifications";

const { url, phase } = defineProps<{ url: string; phase?: VerificationPhase | undefined }>();
const emit = defineEmits<{ open: [] }>();

const t = useT();
</script>

<template>
    <Button
        as="a"
        :href="url"
        target="_blank"
        rel="noopener noreferrer"
        size="small"
        :tier="phase === undefined ? `accent` : `boring`"
        :label="phase === undefined ? t(`sandbox.aiAccountSection.verify`) : t(`sandbox.connectFlow.openAgain`)"
        @click="emit(`open`)"
        @auxclick="emit(`open`)"
    >
        <template #icon><Icon name="external-link" /></template>
    </Button>
</template>
