<script setup lang="ts">
import { ContextMenu } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import type { MenuItem } from "primevue/menuitem";
import { computed, ref } from "vue";
import { useAccess } from "../../../../client/sandbox/access/useAccess";
import { unregistered, writingNow } from "../../../../models/agent-status/agentStatus-standing";
import { useChatContacts } from "../../../../models/contacts/chats/chatContacts";
import { agentMenuItems } from "../../../../models/fleet/presses/agentMenu";
import { useAgentMenu } from "../../../../models/fleet/presses/useAgentMenu";
import { useAgents } from "../../../../models/fleet/useAgents";
import type { useAgentChanges } from "../../review/useAgentChanges";
import AgentReactions from "../cards/AgentReactions.vue";

// THE AGENT PAGE'S SESSION MENU: the one agent menu (models/fleet/presses/agentMenu.ts) the board card and the chat
// list draw too, and on a phone's sheet the marks people left over its rows. The page hands over what is its own:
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
const shared = useAgentMenu(() => anchor.value, useChatContacts());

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
// A desktop's menu hangs from the press's bottom edge, its right end under the press's; a phone's comes up as a sheet.
const open = (event: MouseEvent): void => {
    const pressed = event.currentTarget instanceof HTMLElement ? event.currentTarget : undefined;
    anchor.value = pressed;
    const box = pressed?.getBoundingClientRect();
    menu.value?.show(box === undefined ? event : new MouseEvent(event.type, { clientX: box.right, clientY: box.bottom }));
};
defineExpose({ open });
</script>

<template>
    <ContextMenu ref="menu" :model="items" :header="t(`agents.agentDetail.session`)" :min-width="15">
        <!-- What people have made of this session, and the press that adds a mark: the phone's header gives its width to the title. -->
        <template v-if="marked !== undefined" #head>
            <div class="px-3 pb-2 pt-1">
                <AgentReactions :agent-id="agentId" :reactions="marked.reactions" :sandbox-id="marked.sandboxId" />
            </div>
        </template>
    </ContextMenu>
</template>
