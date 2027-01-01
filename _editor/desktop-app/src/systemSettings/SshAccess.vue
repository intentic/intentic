<script setup lang="ts">
import { Button, Checkbox, CopyButton, formatDateTime, Row, RowGroup, RowNote, SegmentedControl, ToggleSwitch, ui, usePollWhile } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, type Directive, onMounted, ref } from "vue";
import { changeSsh, type FoundKey, isKey, keysOnGithub, loadSsh, ssh, sshChanging, sshRefused } from "../device/intenticOs/ssh";

// SIGNING IN TO THIS PC FROM ANOTHER: off, one row; on, where to sign in to, who is in, and whose keys may. One field takes
// a key or the name of a GitHub account, whose keys are shown to be picked from. The yes itself is given on the system's own
// screen, which takes this one's place for as long.

const REFRESH_EVERY_MS = 5000;

const t = useT();
const vFocus: Directive<HTMLInputElement> = { mounted: (field) => field.focus() };

const busy = computed(() => sshChanging.value !== undefined);
const standing = computed(() => {
    const state = ssh.value;
    if (state === undefined || !state.on) {
        return t(`desktop.os.ssh.off`);
    }
    if (!state.listening) {
        return t(`desktop.os.ssh.notYet`);
    }
    return state.sessions.length === 0 ? t(`desktop.os.ssh.on`) : t(`desktop.os.ssh.signedIn`, { count: state.sessions.length });
});
const address = computed(() => (ssh.value?.addresses[0] === undefined ? undefined : `ssh intentic@${ssh.value.addresses[0]}`));
const places = computed(() => [
    { value: `home`, label: t(`desktop.os.ssh.home`) },
    { value: `anywhere`, label: t(`desktop.os.ssh.anywhere`) },
]);

/* A KEY TO ADD: typed, or picked from what an account has. */
const adding = ref(false);
const typed = ref(``);
const looking = ref(false);
const found = ref<readonly FoundKey[]>();
const picked = ref<readonly string[]>([]);

const stopAdding = (): void => {
    adding.value = false;
    typed.value = ``;
    found.value = undefined;
    sshRefused.value = undefined;
};
const startAdding = (): void => {
    stopAdding();
    adding.value = true;
};
const allow = async (keys: readonly string[]): Promise<void> => {
    if (await changeSsh({ verb: ssh.value?.keys.length === 0 ? `on` : `add`, keys })) {
        stopAdding();
    }
};
const look = async (): Promise<void> => {
    const text = typed.value.trim();
    if (text === `` || looking.value) {
        return;
    }
    if (isKey(text)) {
        await allow([text]);
        return;
    }
    looking.value = true;
    found.value = await keysOnGithub(text);
    picked.value = found.value?.map(({ key }) => key) ?? [];
    looking.value = false;
};

onMounted(() => void loadSsh());
// allow(product-polling): the system answers when it is asked and says nothing by itself when somebody signs in or out; read only while this section is open and SSH is on
usePollWhile(() => ssh.value?.on === true, { everyMs: REFRESH_EVERY_MS, check: loadSsh, immediate: false });
</script>

<template>
    <RowGroup v-if="ssh" :label="t(`desktop.os.ssh.title`)" :aria-busy="busy" data-ssh>
        <template v-if="ssh.keys.length > 0 && !adding" #actions>
            <Button size="small" tier="boring" :disabled="busy" :label="t(`desktop.os.ssh.add`)" @click="startAdding">
                <template #icon><Icon name="plus" /></template>
            </Button>
        </template>
        <Row
            :icon="busy ? `spinner` : undefined"
            :spin="busy"
            :title="t(`desktop.os.ssh.row`)"
            :description="busy ? t(`desktop.os.ssh.answer`) : standing"
        >
            <template #control>
                <Button
                    v-if="ssh.keys.length === 0"
                    size="small"
                    :tier="adding ? `quiet` : `boring`"
                    :disabled="busy"
                    :label="adding ? t(`ui.action.cancel`) : t(`desktop.os.ssh.setUp`)"
                    @click="adding ? stopAdding() : startAdding()"
                />
                <ToggleSwitch
                    v-else
                    class="ui-switch-sm shrink-0"
                    :model-value="ssh.on"
                    :disabled="busy"
                    :aria-label="t(`desktop.os.ssh.title`)"
                    @update:model-value="(on: boolean) => void changeSsh(on ? { verb: `on`, keys: [] } : { verb: `off` })"
                />
            </template>
        </Row>

        <Row v-if="adding" :title="found?.[0]?.name || t(`desktop.os.ssh.whose`)">
            <template #below>
                <form v-if="found === undefined" class="mt-2 flex items-center gap-2" @submit.prevent="() => void look()">
                    <input
                        v-model="typed"
                        v-focus
                        type="text"
                        maxlength="8192"
                        autocomplete="off"
                        autocapitalize="off"
                        spellcheck="false"
                        :aria-label="t(`desktop.os.ssh.whose`)"
                        :disabled="busy || looking"
                        :class="ui.input({ size: `sm` }, `min-w-0 flex-1 font-mono`)"
                    />
                    <Button
                        type="submit"
                        size="small"
                        tier="accent"
                        :loading="busy || looking"
                        :disabled="typed.trim() === ``"
                        :label="isKey(typed) ? t(`desktop.os.ssh.allow`) : t(`desktop.os.ssh.find`)"
                    />
                    <Button
                        v-if="ssh.keys.length > 0"
                        size="small"
                        tier="quiet"
                        :disabled="busy"
                        :label="t(`ui.action.cancel`)"
                        @click="stopAdding"
                    />
                </form>
                <div v-else class="mt-2 flex flex-col gap-2">
                    <label v-for="one in found" :key="one.key" class="flex items-center gap-2 text-xs">
                        <Checkbox v-model="picked" :value="one.key" :disabled="busy" />
                        <span class="min-w-0 font-mono text-2xs break-all select-text">{{ one.fingerprint }}</span>
                    </label>
                    <div class="flex justify-end gap-2">
                        <Button size="small" tier="quiet" :disabled="busy" :label="t(`ui.action.back`)" @click="found = undefined" />
                        <Button
                            size="small"
                            tier="accent"
                            :loading="busy"
                            :disabled="picked.length === 0"
                            :label="t(`desktop.os.ssh.allow`)"
                            @click="() => void allow(picked)"
                        />
                    </div>
                </div>
            </template>
        </Row>
        <RowNote v-if="sshRefused" icon="exclamation-circle" tone="warning">{{ t(`desktop.os.ssh.refused.${sshRefused}`) }}</RowNote>

        <template v-if="ssh.on">
            <Row
                v-for="session in ssh.sessions"
                :key="session.id"
                icon="user"
                tone="info"
                :title="session.name || session.address"
                :description="`${session.address} · ${formatDateTime(session.since * 1000)}`"
            >
                <template #control>
                    <Button
                        size="small"
                        tier="quiet"
                        tone="danger"
                        :disabled="busy"
                        :label="t(`desktop.os.ssh.end`)"
                        @click="() => void changeSsh({ verb: `end`, id: session.id })"
                    />
                </template>
            </Row>
            <Row v-if="address" :title="t(`desktop.os.ssh.address`)">
                <template #control>
                    <code class="font-mono text-xs select-text">{{ address }}</code>
                    <CopyButton :text="address" />
                </template>
            </Row>
            <Row :title="t(`desktop.os.ssh.from`)">
                <template #control>
                    <SegmentedControl
                        :options="places"
                        :model-value="ssh.home ? `home` : `anywhere`"
                        :disabled="busy"
                        @update:model-value="(place: string) => void changeSsh({ verb: `from`, home: place === `home` })"
                    />
                </template>
            </Row>
        </template>
        <Row v-if="ssh.fingerprint && ssh.on" :title="t(`desktop.os.ssh.fingerprint`)">
            <template #description>
                <span class="font-mono text-2xs break-all select-text">{{ ssh.fingerprint }}</span>
            </template>
        </Row>

        <Row v-for="key in ssh.keys" :key="key.fingerprint" icon="key" :title="key.name || t(`desktop.os.ssh.key`)">
            <template #description>
                <span class="font-mono text-2xs break-all select-text">{{ key.fingerprint }}</span>
            </template>
            <template #control>
                <Button
                    size="small"
                    tier="quiet"
                    tone="danger"
                    :disabled="busy"
                    :label="t(`ui.action.remove`)"
                    @click="() => void changeSsh({ verb: `remove`, fingerprint: key.fingerprint })"
                />
            </template>
        </Row>
    </RowGroup>
</template>
