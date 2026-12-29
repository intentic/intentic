<script setup lang="ts">
import type { BrowserPermission, PermissionSetting } from "@intentic/sandbox-contract/schemas/browser-tools";
import { AnchoredOverlay, Button, Icon, type IconName, SegmentedControl } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import type { SiteInfoTools } from "./useSiteInfo";
import { DECIDED, PERMISSION_ICONS, permissionName, siteName } from "./permissionWords";

// The padlock's popover: whether the page in front travels privately, what its site may do in this window's profile,
// each changed where it is read, and clearing everything the site keeps here (which signs the person out of it).

const {
    tools,
    secure,
    dangerous = false,
    decided = DECIDED,
    clears,
} = defineProps<{
    tools: SiteInfoTools;
    secure: boolean;
    // The site is known to do harm, which is said in place of how its page travels.
    dangerous?: boolean;
    // What a site can be given here, where it is not a sandbox's browser: this computer has a camera and a microphone.
    decided?: readonly BrowserPermission[];
    // What clearing it comes to, where that is not all of this browser.
    clears?: string | undefined;
}>();
const t = useT();

const standing = computed((): { readonly icon: IconName; readonly color: string; readonly text: string } => {
    if (dangerous) {
        return { icon: `exclamation-triangle`, color: `text-danger`, text: t(`browsers.tools.dangerous`) };
    }
    return secure
        ? { icon: `lock`, color: `text-success`, text: t(`browsers.tools.secure`) }
        : { icon: `unlock`, color: `text-warning`, text: t(`browsers.tools.insecure`) };
});
const site = computed(() => siteName(tools.origin.value));
const settingOf = (permission: BrowserPermission): PermissionSetting =>
    tools.site.value?.permissions.find((one) => one.permission === permission)?.setting ?? `ask`;
const choices = computed(() => [
    { label: t(`browsers.tools.allow`), value: `allow` as const },
    { label: t(`browsers.tools.ask`), value: `ask` as const },
    { label: t(`browsers.tools.block`), value: `block` as const },
]);
</script>

<template>
    <AnchoredOverlay v-model="tools.open.value" :anchor="tools.anchor.value" side="bottom" cross="start">
        <div class="flex w-80 flex-col gap-3 p-3.5" role="dialog" :aria-label="t(`browsers.tools.siteInfo`)">
            <div class="flex items-start gap-2 text-xs">
                <Icon :name="standing.icon" class="shrink-0" :class="standing.color" />
                <div class="min-w-0 flex-1">
                    <div class="truncate text-xs font-medium text-content">{{ site ?? t(`browsers.tools.thisPage`) }}</div>
                    <div class="text-2xs text-muted">{{ standing.text }}</div>
                </div>
            </div>
            <template v-if="site">
                <div class="flex flex-col gap-1.5">
                    <div v-for="permission in decided" :key="permission" class="flex items-center gap-2">
                        <Icon :name="PERMISSION_ICONS[permission]" class="shrink-0 text-2xs text-muted" />
                        <span class="min-w-0 flex-1 truncate text-xs text-content">{{ permissionName(permission) }}</span>
                        <SegmentedControl
                            :model-value="settingOf(permission)"
                            :options="choices"
                            size="xs"
                            :aria-label="permissionName(permission)"
                            @update:model-value="(setting: PermissionSetting) => tools.set(permission, setting)"
                        />
                    </div>
                    <div v-if="!decided.includes(`camera`)" class="flex items-center gap-2 text-2xs text-muted">
                        <Icon name="camera" class="shrink-0 text-2xs" />
                        <span>{{ t(`browsers.tools.noDevices`) }}</span>
                    </div>
                </div>
                <p v-if="tools.error.value" class="text-2xs text-danger">{{ tools.error.value }}</p>
                <div class="border-t border-line pt-3">
                    <Button size="small" tier="quiet" tone="danger" :label="t(`browsers.tools.clearSite`)" @click="tools.clear()">
                        <template #icon><Icon name="eraser" /></template>
                    </Button>
                    <p class="mt-1 text-3xs text-muted">{{ clears ?? t(`browsers.tools.clearSiteNote`) }}</p>
                </div>
            </template>
        </div>
    </AnchoredOverlay>
</template>
