<script setup lang="ts">
import { Button, Row, RowGroup, SandboxLogo, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, onMounted } from "vue";
import { RouterLink, useRoute, useRouter } from "vue-router";
import { useAuth } from "../../../client/auth/useAuth";
import { normalizeDaemonUrl } from "../../../lib/daemonUrl";
import { useSandbox } from "../../../client/sandbox/useSandbox";
import { rememberedAccount } from "../../../client/directory/deviceDirectory";
import { NOTHING_TO_OPEN_PATH } from "../../../app/environments/nothingToOpen";
import EntryHeadline from "../../auth/entry/EntryHeadline.vue";
import EntryScreen from "../../auth/entry/EntryScreen.vue";
import { liveRecoveryDeps } from "./recoveryDeps";
import { type Candidate, useRecovery } from "./useRecovery";
import { ADD_SANDBOX_HOME_PATH } from "../../../models/sandbox/addSandbox";

// /recover: the sandboxes this device remembers and the account's list lacks, each checked and offered back with one
// press (useRecovery.ts). Reached instead of onboarding when a list offers nothing to open but this device remembers
// sandboxes of the account's own (router/index.ts), from the lost-sandboxes card, and from an /open link to a sandbox
// the list lacks. Nothing left to bring back sends the reader on, to the workspace or to setup.

const t = useT();
const route = useRoute();
const router = useRouter();
const { user } = useAuth();
const { sandboxes } = useSandbox();

// Behind requireAuth, so an account is always there; an empty email remembers nothing and offers nothing.
const email = user.value?.email ?? ``;
// The address an /open link named, when it is one.
const named = [route.query[`url`]].flat()[0];
const asked = named === null || named === undefined ? undefined : normalizeDaemonUrl(named);

const { candidates, checked, recoverable, reconnected, busy, check, reconnect, reconnectAll, forget } = useRecovery(liveRecoveryDeps(email, asked));

// Another database than the one this device remembered, which says more than "lost track of".
const reset = computed(() => rememberedAccount(email)?.resetSince !== undefined);
const hasWorkspace = computed(() => sandboxes.value.some((entry) => entry.lastSeenAt !== null));
const anyOffline = computed(() => candidates.value.some((candidate) => candidate.state.kind === `offline`));

const statusOf = (candidate: Candidate): string => {
    switch (candidate.state.kind) {
        case `checking`:
            return t(`sandbox.recover.checking`);
        case `recoverable`:
            return t(`sandbox.recover.recoverable`);
        case `reconnecting`:
            return t(`sandbox.recover.reconnecting`);
        case `reconnected`:
            return candidate.state.byAddress ? t(`sandbox.recover.reconnectedByAddress`) : t(`sandbox.recover.reconnected`);
        case `offline`:
            return t(`sandbox.recover.offline`);
        case `shared`:
            return t(`sandbox.recover.shared`);
        case `failed`:
            return candidate.state.message;
    }
};

const toneOf = (candidate: Candidate): string => {
    if (candidate.state.kind === `reconnected`) {
        return `text-success`;
    }
    return candidate.state.kind === `failed` ? `text-danger` : `text-muted`;
};

const hostOf = (daemonUrl: string): string => new URL(daemonUrl).host;

const open = async (): Promise<void> => {
    await router.push(`/`);
};

onMounted(async () => {
    await check();
    if (candidates.value.length === 0) {
        // Nothing to open: Home's first run, in the desktop app too (app/environments/nothingToOpen.ts).
        await router.replace(hasWorkspace.value ? `/` : NOTHING_TO_OPEN_PATH);
    }
});
</script>

<template>
    <EntryScreen>
        <EntryHeadline :beats="[t(`sandbox.recover.title`)]">{{ reset ? t(`sandbox.recover.recordsReset`) : t(`sandbox.recover.lostTrack`) }}</EntryHeadline>

        <RowGroup class="mt-7 w-full" :aria-busy="busy">
            <Row
                v-for="candidate in candidates"
                :key="candidate.entry.daemonUrl"
                lead="face"
                :title="candidate.entry.name"
                :description="hostOf(candidate.entry.daemonUrl)"
                indent
            >
                <template #lead="{ mark }">
                    <SandboxLogo :image="candidate.entry.image" :name="candidate.entry.name" :size="mark" plated class="shrink-0 rounded-md" />
                </template>
                <template #control>
                    <Button
                        v-if="candidate.state.kind === `recoverable`"
                        :tier="recoverable > 1 ? `boring` : `accent`"
                        :label="t(`sandbox.recover.reconnect`)"
                        size="small"
                        @click="reconnect(candidate.entry, candidate.state.sandboxId)"
                    />
                    <Button
                        v-else-if="candidate.state.kind === `failed` && candidate.state.sandboxId !== undefined"
                        :label="t(`ui.action.tryAgain`)"
                        tier="boring"
                        size="small"
                        @click="reconnect(candidate.entry, candidate.state.sandboxId)"
                    />
                    <button
                        v-else-if="candidate.state.kind === `offline` || candidate.state.kind === `shared`"
                        type="button"
                        :class="ui.textButton({ size: `xs`, tone: `quiet` })"
                        @click="forget(candidate.entry)"
                    >
                        {{ t(`sandbox.recover.forget`) }}
                    </button>
                    <Icon v-else-if="candidate.state.kind === `checking` || candidate.state.kind === `reconnecting`" name="spinner" spin class="text-muted" />
                    <Icon v-else-if="candidate.state.kind === `reconnected`" name="check-circle" class="text-success" />
                </template>
                <template #below><p class="-mt-1 text-xs" :class="toneOf(candidate)">{{ statusOf(candidate) }}</p></template>
            </Row>
        </RowGroup>

        <div class="mt-5 flex flex-wrap items-center justify-center gap-2">
            <Button v-if="recoverable > 1" tier="accent" :label="t(`sandbox.recover.reconnectAll`)" :disabled="busy" @click="reconnectAll" />
            <Button v-if="reconnected > 0" :label="t(`sandbox.recover.openWorkspace`)" :tier="recoverable > 0 ? `boring` : `accent`" @click="open" />
            <Button v-if="checked && anyOffline" :label="t(`sandbox.recover.checkAgain`)" tier="boring" :disabled="busy" @click="check" />
        </div>

        <RouterLink :to="ADD_SANDBOX_HOME_PATH" :class="ui.textButton({ tone: `quiet` }, `mt-4`)">{{ t(`sandbox.recover.setUpNew`) }}</RouterLink>
    </EntryScreen>
</template>
