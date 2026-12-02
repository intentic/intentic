<!-- What this computer answers where an agent's command would stop for a person, and where a run as administrator would:
     the guardrails' `devices.commands` and `devices.admin`, item by the card's id, each following every computer's answer
     (Guardrails) or set for this one. Saved the moment it is picked, apart from the card's own Save. It replaced the card's
     "Run commands without asking" switch on 2026-12-02. The administrator row only while its switch above is on: with it
     off, no run as administrator happens here to answer. -->
<script setup lang="ts">
import { useT } from "@intentic/ui/i18n";
import GuardrailItemPicker from "../../../../parts/sandbox/GuardrailItemPicker.vue";

const t = useT();

defineProps<{
    /** The card's id, which the guardrails keep this computer's answers under. */
    device: string;
    /** Its "Run commands as administrator" switch is on. */
    admin: boolean;
}>();
</script>

<template>
    <div class="flex flex-col gap-2" data-device-guardrails>
        <div class="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
            <span class="ui-field-label min-w-0">{{ t(`capabilities.deviceGuardrails.commands`) }}</span>
            <GuardrailItemPicker
                use-case="devices.commands"
                :item="device"
                :from="t(`capabilities.deviceGuardrails.allComputers`)"
                :label="t(`capabilities.deviceGuardrails.commands`)"
            />
        </div>
        <div v-if="admin" class="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
            <span class="ui-field-label min-w-0">{{ t(`capabilities.deviceGuardrails.admin`) }}</span>
            <GuardrailItemPicker
                use-case="devices.admin"
                :item="device"
                :from="t(`capabilities.deviceGuardrails.allComputers`)"
                :label="t(`capabilities.deviceGuardrails.admin`)"
            />
        </div>
        <p class="text-2xs text-subtle">{{ t(`capabilities.deviceGuardrails.note`) }}</p>
    </div>
</template>
