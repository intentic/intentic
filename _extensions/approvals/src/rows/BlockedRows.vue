<!-- Approved work standing still until the reader clears what stopped it (a login page, a passcode): one row for all that one
thing stopped, answered once. -->
<script setup lang="ts">
import { type ApprovalSummary, blockedGroups } from "@intentic/sandbox-contract/schemas/approvals";
import { appLink, Button, Icon, Notice, Row, RowGroup, ui } from "@intentic/extension-ui";
import { computed } from "vue";
import ActionBody from "../ActionBody.vue";
import ApprovalMark from "./ApprovalMark.vue";
import ApprovalMeta from "../ApprovalMeta.vue";
import { host } from "../host";
import PostBody from "../PostBody.vue";
import { headlineOf as headline } from "../writes/bulkRun";
import { t } from "../i18n.js";

const { items, canShip, busy, nameOf, logoOf } = defineProps<{
    /** The queue's slice on show; the blocked ones are read off it. */
    items: readonly ApprovalSummary[];
    canShip: boolean;
    busy: boolean;
    nameOf: (item: ApprovalSummary) => string;
    logoOf: (item: ApprovalSummary) => string | undefined;
}>();
const emit = defineEmits<{ continue: [group: readonly ApprovalSummary[]]; reject: [item: ApprovalSummary] }>();

const groups = computed(() => blockedGroups(items));
const browsersLink = appLink(host().href(host().links.browsers()), () => host().navigate(host().links.browsers()));
</script>

<template>
    <RowGroup v-if="groups.length > 0" :label="t(`approvalsView.needsYou`)">
        <Row v-for="[item, ...rest] in groups" :key="item.id">
            <template #lead="{ mark }"><ApprovalMark :item="item" :name="nameOf(item)" :logo="logoOf(item)" :size="mark" /></template>
            <template #description><ApprovalMeta :name="nameOf(item)" :target="item.kind === `post` ? item.target : undefined" :acts-as="item.actsAs" /></template>
            <template #control>
                <button
                    v-if="canShip && rest.length === 0"
                    type="button"
                    :class="ui.iconButton({ size: `lg`, tone: `danger` })"
                    :aria-label="t(`approvalsView.reject`, { item: headline(item) })"
                    v-tooltip.top="{ title: t(`approvalsView.reject2`), note: t(`approvalsView.deletesFile`) }"
                    @click="emit(`reject`, item)"
                >
                    <Icon name="trash" />
                </button>
                <Button
                    v-if="canShip"
                    :label="t(`approvalsView.continue`)"
                    size="small"
                    tier="accent"
                    :disabled="busy"
                    :aria-label="t(`approvalsView.continueItem`, { item: headline(item) })"
                    @click="emit(`continue`, [item, ...rest])"
                >
                    <template #icon><Icon name="play" /></template>
                </Button>
            </template>
            <template #below>
                <div class="sm:pl-10">
                    <PostBody v-if="item.kind === `post`" :post="item" tone="quiet" />
                    <ActionBody v-else :action="item" tone="quiet" />
                    <Notice tone="warning" class="mt-3 max-w-read">
                        {{ item.error ?? t(`approvalsView.blockedNoReason`) }}
                        <a v-bind="browsersLink" :class="ui.textButton()">{{ t(`approvalsView.openBrowsers`) }}</a>
                    </Notice>
                    <!-- The others the same thing stopped, each still its own to drop. -->
                    <ul v-if="rest.length > 0" class="mt-3 flex max-w-read flex-col gap-1 text-xs text-muted">
                        <li v-for="other in rest" :key="other.id" class="flex items-center gap-2">
                            <span class="min-w-0 flex-1 truncate">{{ headline(other) }}</span>
                            <button
                                v-if="canShip"
                                type="button"
                                :class="ui.iconButton({ tone: `danger` })"
                                :aria-label="t(`approvalsView.reject`, { item: headline(other) })"
                                @click="emit(`reject`, other)"
                            >
                                <Icon name="trash" />
                            </button>
                        </li>
                    </ul>
                </div>
            </template>
        </Row>
    </RowGroup>
</template>
