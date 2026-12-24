<!-- The free machine's three ways on for an account that signs in only by email: link Google, buy a machine, or run here. -->
<script setup lang="ts">
import { Button, vAction } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import { RouterLink, useRoute } from "vue-router";
import { useGoogleReturn } from "../../client/auth/googleReturn";
import { sellsPlans } from "../../app/environments/nativeApp";
import { useAuth } from "../../client/auth/useAuth";
import { here, page } from "../../lib/routes/links";
import { ADD_SANDBOX_HOME_PATH, ADD_SANDBOX_QUERY } from "../../models/sandbox/addSandbox";

// Drawn in place of the hosted rung's button while the free machine needs Google linked first (the Add sandbox
// form's `hostedProblem`, add/AddSandboxForm.vue). `chooseMine` is the own-computer rung's press, absent where the ladder offers no such rung.
const t = useT();
const route = useRoute();
const { linkGoogle, user } = useAuth();
const email = computed(() => user.value?.email ?? ``);

const { chooseMine } = defineProps<{ chooseMine?: () => Promise<void> }>();

const linkingGoogle = ref(false);
// Said from the first frame to a reader Google's page sent back without a link.
const linkGoogleError = ref<string | undefined>(useGoogleReturn(() => user.value?.email));
// Google's page, then back to this form with the account able to take the free machine: at the address that puts it up,
// where it was opened over another screen, which the reader used to come back to with the form gone.
const linkGoogleHere = async (): Promise<void> => {
    linkingGoogle.value = true;
    linkGoogleError.value = undefined;
    try {
        await linkGoogle(route.query[ADD_SANDBOX_QUERY] === undefined ? ADD_SANDBOX_HOME_PATH : route.fullPath);
    } catch (refusal) {
        linkGoogleError.value = refusal instanceof Error ? refusal.message : t(`auth.useAuth.linkGoogleFailed`);
        linkingGoogle.value = false;
    }
};
</script>

<template>
    <div class="flex flex-col gap-2 text-left" role="note">
        <p class="text-xs leading-snug text-muted">{{ sellsPlans() ? t(`setup.setup.needsGoogleDetail`, { email }) : t(`setup.setup.needsGoogleNoPlans`, { email }) }}</p>
        <div class="flex flex-wrap gap-2">
            <Button tier="accent" :label="t(`setup.setup.linkGoogle`)" size="small" :loading="linkingGoogle" @click="linkGoogleHere">
                <template #icon><Icon name="google" /></template>
            </Button>
            <Button
                v-if="sellsPlans()"
                :as="RouterLink"
                :to="here(page.account(`billing`))"
                :label="t(`setup.setup.buyMachine`)"
                size="small"
                tier="boring"
            >
                <template #icon><Icon name="credit-card" /></template>
            </Button>
            <Button v-if="chooseMine" :label="t(`setup.setup.runOnThisComputer`)" size="small" tier="boring" v-action="chooseMine">
                <template #icon><Icon name="desktop" /></template>
            </Button>
        </div>
        <p v-if="linkGoogleError" class="text-xs text-danger">{{ linkGoogleError }}</p>
    </div>
</template>
