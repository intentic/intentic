<script setup lang="ts">
import type { CredentialReach } from "@intentic/sandbox-contract/schemas/members";
import type { ToolCeiling } from "@intentic/sandbox-contract/schemas/tool-ceiling";
import { type IconName, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { roleBoundsWords } from "../../../../models/sandbox/roles/roleBounds";
import { useOpenAdvanced } from "../../../../parts/sandbox/pageDetail";

// What an access may spend, said in Simple under its answers: its connections and secrets, its AI accounts and its tools,
// each by the glyph it has in Advanced and each a press that turns the page to Advanced, where it is changed. `undefined` or `all`
// is every one. Tools are left out where an access has no ceiling to say (a person's own answers hold none).

const { credentials, aiAccounts, tools, toolsShown = true } = defineProps<{
    credentials: `all` | CredentialReach | undefined;
    aiAccounts: `all` | readonly string[] | undefined;
    tools?: ToolCeiling | undefined;
    toolsShown?: boolean;
}>();
const t = useT();
const openAdvanced = useOpenAdvanced();

const limits = computed<{ key: string; icon: IconName; text: string }[]>(() => {
    const reach = credentials === undefined || credentials === `all` ? undefined : credentials.capabilities.length + credentials.secrets.length;
    const ai = aiAccounts === undefined || aiAccounts === `all` ? undefined : aiAccounts.length;
    return [
        {
            key: `credentials`,
            icon: `key` as const,
            text: reach === undefined ? t(`sandbox.sandboxAccess.tipReachAllTitle`) : t(`sandbox.accessProfiles.connectionsCount`, { count: reach }, reach),
        },
        {
            key: `aiAccounts`,
            icon: `sparkles` as const,
            text: ai === undefined ? t(`sandbox.sandboxAccess.tipAiAllTitle`) : t(`sandbox.accessProfiles.aiAccountsCount`, { count: ai }, ai),
        },
        ...(toolsShown
            ? [
                  {
                      key: `tools`,
                      icon: `wrench` as const,
                      text: tools === undefined ? t(`sandbox.accessProfiles.everyTool`) : roleBoundsWords([{ tools }]),
                  },
              ]
            : []),
    ];
});
</script>

<template>
    <div class="flex flex-wrap items-center gap-x-4 gap-y-1" data-access-spends>
        <button
            v-for="limit in limits"
            :key="limit.key"
            type="button"
            :class="ui.textButton({ tone: `quiet` }, `h-auto py-0`)"
            :data-spend="limit.key"
            @click="openAdvanced"
        >
            <Icon :name="limit.icon" class="text-2xs" />{{ limit.text }}
        </button>
    </div>
</template>
