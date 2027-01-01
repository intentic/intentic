<script setup lang="ts">
import type { IntenticOsWifiNetwork } from "@intentic/sandbox-contract/schemas/intentic-os";
import { Button, Notice, ToggleSwitch, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, onMounted, ref, type Directive } from "vue";
import { asksPassword, networksDrawn, STRENGTH_WORDS, strengthOf, type Strength } from "./networkCard";
import {
    asking,
    forgetWifi,
    joining,
    joinWifi,
    network,
    scanWifi,
    setWifiRadio,
    stopAsking,
    wifi,
    wifiChanging,
    wifiError,
    wifiScanning,
} from "./settings";

// THE WI-FI, drawn the same in the system bar's network panel (systemPanel/NetworkPanel.vue) and in System settings
// (systemSettings/NetworkPane.vue): Wi-Fi on or off, and the networks in reach with how strong each is and whether it is locked.
// A network is one press: it joins, or a locked one this computer has not joined before asks for its password right under
// it first (and again after a wrong one). One joined before can be forgotten, the press showing where the pointer is. The
// networks are looked for as this opens and at the reader's word, never on a timer: a look takes the adapter seconds.
// Until the first look answers, the network in use stands alone, from the quick status read.

const t = useT();
const { roomy = false } = defineProps<{
    /** In System settings, a page that scrolls: more of the list before "Show all", and no scrolling of its own after. */
    roomy?: boolean;
}>();

onMounted(() => void scanWifi());

/** How many networks show before "Show all": a busy street has dozens. */
const first = computed(() => (roomy ? 12 : 6));

const strengthWord = (strength: Strength): string => t(`desktop.os.network.strength.${STRENGTH_WORDS[strength]}`);

const all = ref(false);
const drawn = computed(() => networksDrawn(wifi.value, network.value));
const listed = computed(() => (all.value ? drawn.value : drawn.value.slice(0, first.value)));
const busy = computed(() => joining.value !== undefined || wifiChanging.value);
/** Whether the networks are worth listing: Wi-Fi there and on, or not known yet. */
const listing = computed(() => wifi.value === undefined || (wifi.value.adapter && wifi.value.enabled));

/* THE PASSWORD, typed here and out of this page at the press: the app hands it to ic on its standard input. */
const password = ref(``);
const reveal = ref(false);
// The field takes the keys as it appears: the press that brought it up was the reader's way of saying they will type.
const vFocus: Directive<HTMLInputElement> = { mounted: (field) => field.focus() };

const join = (picked: IntenticOsWifiNetwork): void => {
    if (picked.active || busy.value) {
        return;
    }
    if (asksPassword(picked)) {
        password.value = ``;
        reveal.value = false;
        asking.value = { ssid: picked.ssid, wrong: false };
        return;
    }
    void joinWifi(picked.ssid);
};
const joinWith = (ssid: string): void => {
    if (password.value === ``) {
        return;
    }
    // Out of the page at the press, whether the network takes it or not.
    const given = password.value;
    password.value = ``;
    void joinWifi(ssid, given);
};
const cancel = (): void => {
    password.value = ``;
    stopAsking();
};
const radio = (on: boolean): void => {
    void setWifiRadio(on);
};
const labelOf = (each: IntenticOsWifiNetwork): string =>
    [
        each.ssid,
        strengthWord(strengthOf(each.signal)),
        each.secured ? t(`desktop.os.network.locked`) : undefined,
        each.known ? t(`desktop.os.network.saved`) : undefined,
    ]
        .filter((part) => part !== undefined)
        .join(`, `);
</script>

<template>
    <div class="flex flex-col gap-1.5" :aria-busy="busy || wifiScanning">
        <!-- WI-FI ON OR OFF, and a new look: the switch only on a computer that has Wi-Fi. -->
        <div class="flex min-h-7 items-center gap-1.5">
            <slot name="title">
                <span class="min-w-0 flex-1 text-xs font-medium text-content">{{ t(`desktop.os.network.wifiLabel`) }}</span>
            </slot>
            <button
                v-if="listing"
                type="button"
                :class="ui.iconButton({ size: `sm` })"
                :disabled="wifiScanning || busy"
                :aria-label="wifiScanning ? t(`desktop.os.network.looking`) : t(`desktop.os.network.lookAgain`)"
                v-tooltip.bottom="t(`desktop.os.network.lookAgain`)"
                @click="scanWifi"
            >
                <Icon name="refresh" :spin="wifiScanning" />
            </button>
            <ToggleSwitch
                v-if="wifi?.adapter"
                :model-value="wifi.enabled"
                :disabled="busy"
                :aria-label="t(`desktop.os.network.wifiLabel`)"
                @update:model-value="radio"
            />
        </div>

        <p v-if="wifi && !wifi.adapter" class="text-2xs text-subtle">{{ t(`desktop.os.network.noAdapter`) }}</p>
        <p v-else-if="wifi && !wifi.enabled" class="text-2xs text-subtle">{{ t(`desktop.os.network.off`) }}</p>

        <!-- THE NETWORKS IN REACH: the one in use, those joined before, the rest; each with its strength and its lock. -->
        <template v-else>
            <ul v-if="listed.length > 0" class="-mx-2 flex flex-col" :class="all && !roomy && `max-h-80 overflow-y-auto`">
                <li v-for="each in listed" :key="each.ssid" class="flex flex-col">
                    <div
                        class="group flex items-center rounded-md transition-colors"
                        :class="!each.active && `hover:bg-overlay focus-within:bg-overlay`"
                    >
                        <component
                            :is="each.active ? `div` : `button`"
                            :type="each.active ? undefined : `button`"
                            class="flex min-w-0 flex-1 items-center gap-2.5 px-2 py-1.5 text-left focus-visible:outline-none"
                            :class="!each.active && busy && `cursor-default`"
                            :disabled="each.active ? undefined : busy"
                            :aria-label="labelOf(each)"
                            @click="join(each)"
                        >
                            <!-- Four bars, as many lit as the signal is strong. -->
                            <span class="flex h-3 shrink-0 items-end gap-px" aria-hidden="true">
                                <span
                                    v-for="bar in 4"
                                    :key="bar"
                                    class="w-1 rounded-sm"
                                    :class="[
                                        [`h-1`, `h-1.5`, `h-2`, `h-3`][bar - 1],
                                        bar <= strengthOf(each.signal) ? (each.active ? `bg-link` : `bg-content`) : `bg-content/20`,
                                    ]"
                                />
                            </span>
                            <!-- The name, its lock right after it, so the locks never wander with what stands at the end. -->
                            <span class="flex min-w-0 flex-1 items-center gap-1.5">
                                <span class="min-w-0 truncate text-xs" :class="each.active ? `font-medium text-content` : `text-content`">{{
                                    each.ssid
                                }}</span>
                                <Icon v-if="each.secured" name="lock" class="shrink-0 text-2xs text-subtle" aria-hidden="true" />
                            </span>
                            <span v-if="joining === each.ssid" class="flex shrink-0 items-center gap-1 text-2xs text-muted">
                                <Icon name="spinner" spin aria-hidden="true" />
                                {{ t(`desktop.os.network.joining`) }}
                            </span>
                            <span v-else-if="each.active" class="flex shrink-0 items-center gap-1 text-2xs font-medium text-success">
                                <Icon name="check" aria-hidden="true" />
                                {{ t(`desktop.os.network.connected`) }}
                            </span>
                            <span v-else-if="each.known" class="shrink-0 text-2xs text-subtle">{{ t(`desktop.os.network.saved`) }}</span>
                        </component>
                        <!-- Forgetting: always beside the network in use; beside one only saved, where the pointer or the keys are. -->
                        <button
                            v-if="each.known || each.active"
                            type="button"
                            :class="
                                ui.textButton(
                                    { tone: `subtle`, size: `xs` },
                                    `shrink-0 pe-2`,
                                    !each.active &&
                                        `opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 pointer-coarse:opacity-100`,
                                )
                            "
                            :disabled="busy"
                            :aria-label="t(`desktop.os.network.forgetOf`, { name: each.ssid })"
                            @click="forgetWifi(each.ssid)"
                        >
                            {{ t(`desktop.os.network.forget`) }}
                        </button>
                    </div>

                    <!-- Its password, asked for before the first join, and again after a wrong one. Escape puts it away,
                         not what it stands in. -->
                    <form v-if="asking?.ssid === each.ssid" class="flex flex-col gap-2 pt-1 pb-2 ps-8 pe-2" @submit.prevent="joinWith(each.ssid)">
                        <div class="flex items-center gap-1">
                            <input
                                v-model="password"
                                v-focus
                                :type="reveal ? `text` : `password`"
                                autocomplete="off"
                                :placeholder="t(`desktop.os.network.password`, { name: each.ssid })"
                                :aria-label="t(`desktop.os.network.password`, { name: each.ssid })"
                                :class="ui.input({ size: `sm` }, `min-w-0 flex-1`)"
                                @keydown.esc.stop="cancel"
                            />
                            <button
                                type="button"
                                :class="ui.iconButton({ size: `sm`, on: reveal })"
                                :aria-pressed="reveal"
                                :aria-label="t(`desktop.os.network.show`)"
                                @click="reveal = !reveal"
                            >
                                <Icon :name="reveal ? `eye-slash` : `eye`" />
                            </button>
                        </div>
                        <div class="flex flex-wrap items-center justify-end gap-2">
                            <p v-if="asking.wrong" class="me-auto min-w-0 text-2xs text-warning">{{ t(`desktop.os.network.wrongPassword`) }}</p>
                            <Button size="small" tier="quiet" :label="t(`ui.action.cancel`)" :disabled="busy" @click="cancel" />
                            <Button
                                tier="accent"
                                size="small"
                                type="submit"
                                :label="t(`desktop.os.network.join`)"
                                :disabled="password === `` || busy"
                            />
                        </div>
                    </form>
                </li>
            </ul>
            <p v-else-if="wifiScanning" class="flex items-center gap-1.5 text-2xs text-subtle">
                <Icon name="spinner" spin aria-hidden="true" />{{ t(`desktop.os.network.looking`) }}
            </p>
            <p v-else-if="wifi" class="text-2xs text-subtle">{{ t(`desktop.os.network.none`) }}</p>
            <button
                v-if="!all && drawn.length > first"
                type="button"
                :class="ui.textButton({ tone: `quiet`, size: `xs` }, `self-start`)"
                @click="all = true"
            >
                <Icon name="chevron-down" class="shrink-0" />
                <span>{{ t(`desktop.os.network.showAll`, { count: drawn.length }) }}</span>
            </button>
        </template>

        <Notice v-if="wifiError" tone="warning" class="text-2xs" :dismiss-label="t(`ui.action.dismiss`)" @dismiss="wifiError = undefined">
            <span class="block font-medium">{{
                wifiError.ssid === undefined ? t(`desktop.os.network.didntChange`) : t(`desktop.os.network.couldNotJoin`, { name: wifiError.ssid })
            }}</span>
            <span v-if="wifiError.reason" class="mt-0.5 block font-mono break-words">{{ wifiError.reason }}</span>
        </Notice>
    </div>
</template>
