<!-- A NAME AND A PASSWORD, asked for by the site itself (a router, a printer) or by the proxy on the way to it, in a row between
     the address bar and the page. What is typed goes to the page's engine alone. -->
<script setup lang="ts">
import { errorMessage } from "@intentic/base/errors";
import { Button, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, onMounted, ref, useTemplateRef } from "vue";
import type { LocalBrowserHost, LocalBrowserLogin } from "../../app/environments/localHost";
import { siteName } from "../../features/browsers/siteInfo/permissionWords";

const { host, login } = defineProps<{ host: Pick<LocalBrowserHost, `logIn`>; login: LocalBrowserLogin }>();

const t = useT();
const site = computed(() => (login.proxy ? login.site : (siteName(login.site) ?? login.site)));
const name = ref(``);
const password = ref(``);
const answering = ref(false);
const failed = ref<string>();
const first = useTemplateRef<HTMLInputElement>(`first`);
onMounted(() => first.value?.focus());

const answer = async (given?: { readonly name: string; readonly password: string }): Promise<void> => {
    answering.value = true;
    failed.value = undefined;
    try {
        await host.logIn(login.id, given);
    } catch (error) {
        failed.value = errorMessage(error);
    } finally {
        answering.value = false;
    }
};
</script>

<template>
    <form
        class="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-t border-line bg-card px-3 py-1.5 text-xs"
        :aria-label="site"
        @submit.prevent="answer({ name, password })"
        @keydown.esc="answer()"
    >
        <span class="text-content">{{ t(`local.browser.login.wants`, { site }) }}</span>
        <input
            ref="first"
            v-model="name"
            autocomplete="off"
            autocapitalize="off"
            spellcheck="false"
            :placeholder="t(`local.browser.login.name`)"
            :aria-label="t(`local.browser.login.name`)"
            :class="ui.input({ size: `sm` }, `w-40`)"
        />
        <input
            v-model="password"
            type="password"
            autocomplete="off"
            :placeholder="t(`local.browser.login.password`)"
            :aria-label="t(`local.browser.login.password`)"
            :class="ui.input({ size: `sm` }, `w-40`)"
        />
        <span v-if="failed ?? login.again" class="text-2xs text-danger" role="alert">{{ failed ?? t(`local.browser.login.wrong`) }}</span>
        <span v-if="login.open" class="text-2xs text-warning">{{ t(`local.browser.login.open`) }}</span>
        <span class="ml-auto flex items-center gap-1.5">
            <Button type="button" size="small" tier="quiet" :disabled="answering" :label="t(`ui.action.cancel`)" @click="answer()" />
            <Button type="submit" size="small" tier="accent" :disabled="answering" :label="t(`ui.action.signIn`)" />
        </span>
    </form>
</template>
