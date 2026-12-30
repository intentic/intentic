<!-- The agreement a press makes, in small print under it: a first sign-in makes the account. -->
<script setup lang="ts">
import { ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";

const t = useT();

const { brief = false } = defineProps<{
    /** Without what the account keeps, which the privacy policy it links says too: a dialog scanned rather than read. */
    readonly brief?: boolean;
}>();

// Each named on its own: breaking the acceptable use policy can destroy a hosted machine without notice.
const PAGES = { terms: `terms`, use: `acceptable-use`, privacy: `privacy` } as const;
</script>

<template>
    <p class="text-xs text-balance text-subtle">
        <template v-if="!brief">{{ t(`auth.terms.kept`) }} {{ ` ` }}</template>
        <i18n-t keypath="auth.terms.agree" scope="global">
            <template v-for="(page, name) in PAGES" :key="name" #[name]
                ><a :href="`https://intentic.dev/${page}/`" target="_blank" rel="noopener" :class="ui.textButton({ tone: `subtle`, inline: true, dotted: true })">{{ t(`auth.terms.${name}`) }}</a></template
            >
        </i18n-t>
    </p>
</template>
