<!-- A new tab of somebody with no sandbox: the way to a first one, or to sign in. -->
<script setup lang="ts">
import { Button } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { ADD_SANDBOX_PATH } from "../../../models/sandbox/addSandbox";
import { SIGN_IN_PATH } from "../sandboxPaths";

const { signedIn } = defineProps<{ signedIn: boolean }>();
const emit = defineEmits<{ go: [path: string] }>();

const t = useT();
</script>

<template>
    <section class="flex flex-col items-center gap-4" :aria-label="t(`shared.sandboxes`)">
        <p class="text-sm font-medium text-content">{{ signedIn ? t(`local.browser.newTab.none`) : t(`local.browser.newTab.signedOut`) }}</p>
        <Button
            size="small"
            tier="accent"
            :label="signedIn ? t(`sandbox.words.addSandbox`) : t(`local.browser.you.signIn`)"
            @click="emit(`go`, signedIn ? ADD_SANDBOX_PATH : SIGN_IN_PATH)"
        />
    </section>
</template>
