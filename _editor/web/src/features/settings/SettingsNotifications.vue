<script setup lang="ts">
import { Button, Row, RowGroup, SegmentedControl, ToggleSwitch } from "@intentic/ui";
import { computed, onMounted, ref, watch } from "vue";
import { usePushNotifications } from "../../workbench/push/usePushNotifications";
import { usePushReach } from "../../workbench/push/usePushReach";
import { type Chime, playChime } from "../../workbench/browser-tab/chimes";
import { sendTestNotice } from "../../shell/browser-tab/desktopSignal";
import { chimeAlerts, chimeAsks, chimeFinished, noticeAsks, noticeFinished, tabStatus } from "../../workbench/browser-tab/tabPreferences";
import { desktopVersion } from "../../app/environments/desktop";
import { silenceMessages } from "../../app/preferences/silenceMessages";
import { updatePace, type UpdatePace } from "../../app/preferences/updatePace";
import { embedded, nativeSetsNotifications, tellNative } from "../../app/environments/nativeApp";
import { askDesktopNoticeSetting, desktopNotices, desktopNoticeSetting } from "../../app/environments/desktopNotices";
import { readerHere } from "../../workbench/browser-tab/readerHere";
import { pushUnsupportedReason } from "./pushAdvice";
import { useT } from "@intentic/ui/i18n";
import DetailSwitch from "../../parts/sandbox/DetailSwitch.vue";
import { usePageDetail } from "../../parts/sandbox/pageDetail";
import AlertHint from "./hints/AlertHint.vue";
import SilenceHint from "./hints/SilenceHint.vue";
import StatusMarkHint from "./hints/StatusMarkHint.vue";
import PushReachRow from "./PushReachRow.vue";

// Whether this sandbox may reach you when you're not looking at it. Per-device: enabling here does not affect other
// devices, and the daemon suppresses sends while any tab on this sandbox is open and active. Shown as a footnote under
// the group, not as rows, since a control-less Row reads as broken.

const t = useT();

// One Simple | Advanced switch for the page (parts/sandbox/pageDetail.ts): Simple is whether this device is told, and
// with which sounds, with the test a newly switched-on push offers; Advanced adds the mark on the tab or the app's icon
// and the desktop app's own test notice.
//
// INSIDE THE PHONE APP the app notifies the phone, and Android keeps the switch: a press here opens it, as the one on the
// app's More tab does (an app build from before that says where it is). Beside it stands the one sound that rings over a
// page on screen. This page has no tab, so nothing is left for Advanced to add.
const inPhoneApp = embedded();
const opensPhone = nativeSetsNotifications();
const openPhone = (): void => void tellNative({ kind: `notifications` });
const detail = usePageDetail(`notifications`, () => t(`settings.section.notifications`), [`status-badge`], { shown: () => !inPhoneApp });
const { advanced, level } = detail;

const { state, busy, error, delivered, canToggle, enable, disable, sendTest } = usePushNotifications();
const { reach, choose, error: reachError } = usePushReach();

const enabled = computed(() => state.value === `on`);
// The switch shows where a press is taking it while the chain runs, then where it landed. PrimeVue's ToggleSwitch keeps
// its own copy of a press and lets go of it only when its model changes, so a refusal that leaves `state` off (a
// blocked permission, a dismissed prompt, a push service that would not register) held the switch on, and a block
// disabled it there for good.
const pressed = ref<boolean | undefined>(undefined);
const shown = computed(() => pressed.value ?? enabled.value);

// Proves only the daemon's half; a missing notification points to this device's own notification settings.
const sent = computed(() => {
    if (delivered.value === undefined) {
        return undefined;
    }
    return t(`settings.settingsNotifications.sentTo`, { count: delivered.value }, delivered.value);
});

const settle = async (next: boolean): Promise<void> => {
    pressed.value = next;
    try {
        await (next ? enable() : disable());
    } finally {
        pressed.value = undefined;
    }
};
const toggle = (next: boolean): void => void settle(next);

// Inside a desktop app that puts up the system's notifications and marks its icon (desktopSignal.ts, desktopBadge.ts):
// its window takes no push, has no tab and lives in the tray, so these are the app's own surfaces for the same news.
const inApp = desktopNotices();

// A system with notifications switched off drops every one without a word, so the app is asked whether it shows them:
// as this opens, after a test, and whenever the reader comes back (from the system's own settings, likely as not).
const askSystem = (): void => {
    if (inApp) {
        askDesktopNoticeSetting();
    }
};
onMounted(askSystem);
watch(readerHere, (here) => {
    if (here) {
        askSystem();
    }
});
const sendDesktopTest = (): void => {
    sendTestNotice();
    askSystem();
};
const systemOff = computed((): string | undefined => {
    switch (desktopNoticeSetting.value) {
        case `off-user`:
            return t(`settings.settingsNotifications.systemOffUser`);
        case `off-app`:
            return t(`settings.settingsNotifications.systemOffApp`);
        case `off-policy`:
            return t(`settings.settingsNotifications.systemOffPolicy`);
        case `none`:
            return t(`settings.settingsNotifications.systemNoService`);
        default:
            return undefined;
    }
});

// The browser tab's own signals (shell/browser-tab/): per browser, no daemon involved. A sound switched on is played at
// once, so the reader hears what they chose, and the click is what lets this page make sound at all later.
const chimeSwitch =
    (preference: typeof chimeAsks, chime: Chime) =>
    (next: boolean): void => {
        preference.value = next;
        if (next) {
            void playChime(chime);
        }
    };
const setChimeAlerts = chimeSwitch(chimeAlerts, `alert`);
const setChimeAsks = chimeSwitch(chimeAsks, `asks`);
const setChimeFinished = chimeSwitch(chimeFinished, `finished`);
const soundsHeading = computed(() => {
    if (inPhoneApp) {
        return t(`settings.settingsNotifications.sounds`);
    }
    return inApp ? t(`settings.settingsNotifications.soundsAwayApp`) : t(`settings.settingsNotifications.soundsAway`);
});
// Why this window can't take push, in the words that fit it: the Home Screen only where adding the app there helps.
const unsupportedLine = (): string => {
    const reason = pushUnsupportedReason({
        userAgent: globalThis.navigator?.userAgent ?? ``,
        desktopApp: desktopVersion() !== undefined,
        standalone: globalThis.matchMedia?.(`(display-mode: standalone)`).matches ?? false,
        maxTouchPoints: globalThis.navigator?.maxTouchPoints ?? 0,
    });
    if (reason === `home-screen`) {
        return t(`settings.settingsNotifications.unsupportedHomeScreen`);
    }
    if (reason === `desktop-app`) {
        return t(`settings.settingsNotifications.unsupportedDesktopApp`);
    }
    return t(`settings.settingsNotifications.unsupportedBrowser`);
};

const updateChoices = computed(
    () =>
        [
            { label: t(`settings.settingsNotifications.updatesAway`), value: `away` },
            { label: t(`settings.settingsNotifications.updatesAsap`), value: `asap` },
        ] satisfies readonly { label: string; value: UpdatePace }[],
);

// One line per distinct state; `denied` matters since the page cannot re-prompt after a block.
const status = computed(() => {
    switch (state.value) {
        case `unsupported`:
            return unsupportedLine();
        case `denied`:
            return t(`settings.settingsNotifications.blocked`);
        default:
            return undefined;
    }
});
</script>

<template>
    <div class="flex flex-col gap-6">
        <!-- The page's switch, where no hub draws it beside the title. -->
        <div v-if="!detail.hosted && detail.offered.value" class="flex justify-end">
            <DetailSwitch v-model="level" page :label="t(`settings.section.notifications`)" />
        </div>
        <div v-if="inApp" class="flex flex-col gap-2">
            <RowGroup data-setting="desktop-notifications" :label="t(`settings.settingsNotifications.noticesAway`)">
                <Row as="label" icon="exclamation-circle" :title="t(`settings.settingsNotifications.chimeAsks`)">
                    <template #control><ToggleSwitch v-model="noticeAsks" /></template>
                </Row>
                <Row as="label" icon="check-circle" :title="t(`settings.settingsNotifications.chimeFinished`)">
                    <template #control><ToggleSwitch v-model="noticeFinished" /></template>
                </Row>
                <Row v-if="advanced" icon="send" :title="t(`settings.settingsNotifications.sendTest`)">
                    <template #control>
                        <Button size="small" tier="boring" @click="sendDesktopTest">
                            {{ t(`settings.settingsNotifications.sendTest2`) }}
                        </Button>
                    </template>
                </Row>
            </RowGroup>
            <p v-if="systemOff" class="text-xs text-warning">{{ systemOff }}</p>
        </div>

        <div class="flex flex-col gap-2" data-setting="push-notifications">
            <RowGroup v-if="opensPhone" :label="t(`shell.mobileMenu.phone`)">
                <Row as="button" icon="mobile" :title="t(`settings.section.notifications`)" chevron @click="openPhone" />
                <PushReachRow v-if="reach" :reach="reach" @choose="choose" />
            </RowGroup>
            <template v-else-if="inPhoneApp">
                <p class="px-1 text-sm text-muted">{{ t(`settings.settingsNotifications.inPhoneApp`) }}</p>
                <RowGroup v-if="reach"><PushReachRow :reach="reach" @choose="choose" /></RowGroup>
            </template>
            <RowGroup v-else :label="t(`settings.settingsNotifications.pushNotifications`)">
                <Row icon="bolt" :title="t(`settings.settingsNotifications.notifyDevice`)" :description="status">
                    <template #control><ToggleSwitch :model-value="shown" :disabled="!canToggle" @update:model-value="toggle" /></template>
                </Row>
                <Row v-if="enabled" icon="send" :title="t(`settings.settingsNotifications.sendTest`)">
                    <template #control>
                        <Button size="small" tier="boring" :disabled="busy" @click="sendTest">
                            {{ t(`settings.settingsNotifications.sendTest2`) }}
                        </Button>
                    </template>
                </Row>
                <PushReachRow v-if="reach" :reach="reach" @choose="choose" />
            </RowGroup>
            <p v-if="error ?? reachError" class="text-xs text-danger">{{ error ?? reachError }}</p>
            <p v-else-if="sent" class="flex items-center gap-1.5 text-xs text-muted">
                <Icon name="check-circle" class="shrink-0 text-success" />{{ sent }}
            </p>
        </div>

        <!-- The platform's own message and the account's, not this device's: it reaches every device, or the mail. -->
        <RowGroup data-setting="sandbox-silence">
            <Row as="label" icon="server" :title="t(`settings.settingsNotifications.silence`)">
                <template #hint><SilenceHint /></template>
                <template #control><ToggleSwitch v-model="silenceMessages" /></template>
            </Row>
        </RowGroup>

        <!-- One switch for one mark: the tab's in a browser, the app's icon in the app, whose window has no tab. -->
        <RowGroup
            v-if="advanced && !inPhoneApp"
            data-setting="status-badge"
            :label="inApp ? t(`settings.settingsNotifications.appIcon`) : t(`settings.settingsNotifications.browserTab`)"
        >
            <Row
                as="label"
                :icon="inApp ? `desktop` : `browsers`"
                :title="inApp ? t(`settings.settingsNotifications.appIconStatus`) : t(`settings.settingsNotifications.tabStatus`)"
            >
                <template #hint><StatusMarkHint :app="inApp" /></template>
                <template #control><ToggleSwitch v-model="tabStatus" /></template>
            </Row>
        </RowGroup>

        <!-- The heading says when they play, once for all of them. An alert's plays while the reader is here too, and its row says so. -->
        <RowGroup data-setting="sounds" :label="soundsHeading">
            <Row as="label" icon="bell" :title="t(`settings.settingsNotifications.chimeAlerts`)">
                <template #hint><AlertHint /></template>
                <template #control><ToggleSwitch :model-value="chimeAlerts" @update:model-value="setChimeAlerts" /></template>
            </Row>
            <Row v-if="!inPhoneApp" as="label" icon="exclamation-circle" :title="t(`settings.settingsNotifications.chimeAsks`)">
                <template #control><ToggleSwitch :model-value="chimeAsks" @update:model-value="setChimeAsks" /></template>
            </Row>
            <Row v-if="!inPhoneApp" as="label" icon="check-circle" :title="t(`settings.settingsNotifications.chimeFinished`)">
                <template #control><ToggleSwitch :model-value="chimeFinished" @update:model-value="setChimeFinished" /></template>
            </Row>
        </RowGroup>

        <!-- The page's reload and the desktop app's restart alike: the last things Intentic itself would interrupt for. -->
        <RowGroup data-setting="updates">
            <Row icon="refresh" :title="t(`settings.settingsNotifications.updates`)">
                <template #control><SegmentedControl v-model="updatePace" :options="updateChoices" wrap /></template>
            </Row>
        </RowGroup>
    </div>
</template>
