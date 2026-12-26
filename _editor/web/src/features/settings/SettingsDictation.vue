<script setup lang="ts">
import { RowGroup } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import DictationRow from "./DictationRow.vue";

// Dictation where Voice is not offered (a phone's browser, whose composer dictates too). Anywhere else its row stands in
// Voice's list (SettingsVoice.vue).

const t = useT();
</script>

<template>
    <RowGroup :label="t(`settings.settingsDictation.group`)"><DictationRow /></RowGroup>
</template>
