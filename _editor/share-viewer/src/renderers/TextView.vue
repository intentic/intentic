<script setup lang="ts">
import Code from "@intentic/ui/src/components/primitives/Code.vue";
import { computed } from "vue";
import { langFor } from "../renderers";

// Plain text and code, as the kit draws code: coloured where the name says which language, wrapped where it is prose
// a phone would otherwise scroll sideways through.
const { bytes, path } = defineProps<{ bytes: Uint8Array; path: string }>();
const text = computed(() => new TextDecoder().decode(bytes));
const lang = computed(() => langFor(path));
</script>

<template>
    <div class="mx-auto w-full max-w-5xl px-3 py-4 sm:px-6 sm:py-6">
        <Code :code="text" :lang="lang" :wrap="lang === undefined" />
    </div>
</template>
