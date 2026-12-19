<script setup lang="ts">
import { ContextMenu, Icon, type IconName, ResponsiveOverlay } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import type { MenuItem } from "primevue/menuitem";
import { computed, ref } from "vue";
import { useAccess } from "../../../../client/sandbox/access/useAccess";
import { unregistered, writingNow } from "../../../../models/agent-status/agentStatus-standing";
import { agentMenuItems } from "../../../../models/fleet/presses/agentMenu";
import { useAgentMenu } from "../../../../models/fleet/presses/useAgentMenu";
import { useAgents } from "../../../../models/fleet/useAgents";
import type { useAgentChanges } from "../../review/useAgentChanges";
import AgentReactions from "../cards/AgentReactions.vue";

// THE AGENT PAGE'S SESSION MENU: the one agent menu (models/fleet/presses/agentMenu.ts) the board card and the chat
// list draw too, the kit's ContextMenu on a desktop and a thumb sheet on a phone. The page hands over what is its own:
// Land, which its header (its review's foot on a phone) draws, so only a land that press stood down for is a row here;
// its name chip, which a phone's header drops; and the presses that open what only it draws, the rename field, the
// hand-over dialog and the discard confirm, handed back to it as events.

const t = useT();

const { changes, agentId, phone, retryLand = false, renameable, streaming } = defineProps<{
    agentId: string;
    // AgentDetail's one useAgentChanges instance; a second one here would desync the panel's busy/error state.
    changes: ReturnType<typeof useAgentChanges>;
    // The phone, whose header dropped the session chip and the marks: the menu offers the one and leads with the other.
    phone: boolean;
    // A refused land turned the header's press into the fix, so landing again is offered here instead.
    retryLand?: boolean;
    // Whether this agent can be renamed at all (a local, named one).
    renameable: boolean;
    streaming: boolean;
}>();
// `discard` and `forceLand` go up as modals, which live on the page, not inside a closing menu; `rename` and `handOver`
// are the header's own field and dialog.
const emit = defineEmits<{ discard: []; forceLand: []; rename: []; handOver: [] }>();

const { agentById } = useAgents();
const { can } = useAccess();
const anchor = ref<HTMLElement>();
const shared = useAgentMenu(() => anchor.value);

// Every land here goes through one place: a turn still writing asks first (the page's confirm), otherwise it lands.
const pressLand = (land: () => void): void => {
    const agent = agentById(agentId);
    if (agent !== undefined && writingNow(agent)) {
        emit(`forceLand`);
        return;
    }
    land();
};

const items = computed<MenuItem[]>(() => {
    const agent = agentById(agentId);
    if (agent === undefined) {
        return [];
    }
    return agentMenuItems(
        agent,
        { ...shared.facts.value, here: true, landDrawn: true, landRetry: retryLand, nameDrawn: !phone, streaming },
        {
            ...shared.act,
            // Puts back what left the workspace, the whole output rather than the remainder, through the page's own busy line.
            land: (_agent, chosen) => pressLand(() => void (chosen === `reland` ? changes.land(`check`, `cumulative`) : changes.land())),
            archive: () => void changes.archive(),
            rename: renameable && can(`agents.rename`) ? () => emit(`rename`) : undefined,
            handOver: () => emit(`handOver`),
            discard: () => emit(`discard`),
        },
    );
});

// The session as its marks see it, or nothing for one the daemon has no entry for (a mark would answer 404).
const marked = computed(() => {
    const agent = agentById(agentId);
    return agent === undefined || unregistered(agent.status) ? undefined : agent;
});

const menu = ref<InstanceType<typeof ContextMenu>>();
const sheetOpen = ref(false);
// A desktop's menu hangs from the press's bottom edge, its right end under the press's; a phone's comes up as a sheet.
const open = (event: MouseEvent): void => {
    const pressed = event.currentTarget instanceof HTMLElement ? event.currentTarget : undefined;
    anchor.value = pressed;
    if (phone) {
        sheetOpen.value = true;
        return;
    }
    const box = pressed?.getBoundingClientRect();
    menu.value?.show(box === undefined ? event : new MouseEvent(event.type, { clientX: box.right, clientY: box.bottom }));
};
defineExpose({ open });

// The sheet's rows: a group's rows under its name, as the desktop's flyout lists them.
const run = (item: MenuItem): void => {
    sheetOpen.value = false;
    item.command?.({ originalEvent: new Event(`click`), item });
};
const ROW = `ui-row-select flex min-h-12 w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-sm disabled:opacity-40`;
</script>

<template>
    <ContextMenu v-if="!phone" ref="menu" :model="items" :min-width="14" />
    <ResponsiveOverlay v-else v-model="sheetOpen" :anchor="anchor" :header="t(`agents.agentDetail.session`)">
        <div class="flex flex-col p-1" role="menu">
            <!-- What people have made of this session, and the press that adds a mark: the phone's header gives its width to the title. -->
            <div v-if="marked !== undefined" class="px-3 pb-2 pt-1">
                <AgentReactions :agent-id="agentId" :reactions="marked.reactions" :sandbox-id="marked.sandboxId" />
            </div>
            <template v-for="(item, at) in items" :key="at">
                <hr v-if="item.separator" class="my-1 border-line-subtle" />
                <template v-else-if="item.items !== undefined">
                    <span class="flex items-baseline gap-3 px-3 pt-2 pb-1 text-xs text-subtle">
                        <Icon v-if="item.icon" :name="item.icon as IconName" class="w-5 shrink-0 text-base" />{{ item.label }}
                    </span>
                    <button
                        v-for="(child, index) in item.items"
                        :key="index"
                        type="button"
                        :role="`checked` in child ? `menuitemradio` : `menuitem`"
                        :class="ROW"
                        :aria-checked="`checked` in child ? child[`checked`] === true : undefined"
                        @click="run(child)"
                    >
                        <Icon v-if="child[`checked`] === true" name="check" class="w-5 shrink-0 text-base text-link" />
                        <Icon v-else-if="child.icon" :name="child.icon as IconName" class="w-5 shrink-0 text-base text-muted" />
                        <span v-else class="w-5 shrink-0" />
                        <span class="min-w-0 flex-1 text-content">{{ child.label }}</span>
                    </button>
                </template>
                <button v-else type="button" role="menuitem" :class="ROW" :disabled="item.disabled === true" @click="run(item)">
                    <Icon :name="item.icon as IconName" class="w-5 shrink-0 text-base" :class="item[`danger`] === true ? `text-danger` : `text-muted`" />
                    <span class="min-w-0 flex-1" :class="item[`danger`] === true ? `text-danger` : `text-content`">
                        {{ item.label }}
                        <span v-if="item[`hint`]" class="mt-0.5 block text-xs text-muted">{{ item[`hint`] }}</span>
                    </span>
                </button>
            </template>
        </div>
    </ResponsiveOverlay>
</template>
