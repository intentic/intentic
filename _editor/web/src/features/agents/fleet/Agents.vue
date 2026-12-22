<script setup lang="ts">
import { useDevice } from "@intentic/ui";
import { computed, nextTick } from "vue";
import { useWallpaper } from "../../../skins/useWallpaper";
import { computerAgents } from "../../../client/sandbox/useDaemonRoutes";
import ChatCapacityRail from "../../chat/panel/capacity/ChatCapacityRail.vue";
import type { CapacityMine } from "../../chat/panel/capacity/chatCapacity";
import { useCapacityRail } from "../../chat/panel/capacity/capacityMemory";
import { useShellChatLink } from "../../chat/panel/shellChatLink";
import { chatRailOnScreen, showChat } from "../../../models/conversations/panel/chatPanelLayout";
import { draftConversation } from "../../../models/conversations/panel/useChat-reveal";
import { summonChat } from "../../../models/conversations/run/summon";
import { useChat } from "../../../models/conversations/run/useChat";
import { focusComposer } from "../../../models/conversations/tabs/useChat-tabs";
import AgentsView from "../board/AgentsView.vue";

/* The Agents area (/agents): every registered conversation in one lifecycle, with workspace and isolated placement shown
   on the same board, the chat standing on its right (shell/side). Also what a desktop's /chat lands on, what a
   popped-out chat's window draws beside it (shell/window/FloatingSection.vue), and a folder window's Agents page, where
   this computer runs agents itself (local/agents/LocalAgents.vue). */

/* USAGE LEFT STANDS ONCE, WHERE THERE IS ROOM FOR IT. The chat beside the board draws it in its own side rail, under its
   checklist, once the chat is wide enough for that rail (ChatPanel.vue `showsRail`). Until then, and while the chat is
   folded into its bookmark or in a window of its own, it stands in the board's bottom-right corner instead (AgentsView's
   `corner` slot), the same one column the chat draws, on a card's ground, and the Finished lane above it gives up the
   cards it has no room for, so it never makes the board scroll (cornerFit.ts). Until 2026-11-23 it was a strip under the
   whole board with the providers laid side by side, which read as a table of bars no one could follow. While Finished
   scrolls past its window (expanded, the archive, a filter's matches) it folds to one row, a figure per provider, so the
   cards have the height; a press opens it in place. It never moves to another lane, which would make a press in
   Finished's header shift a column the reader was not looking at. A phone's board is a screen of its own, with no room
   for it. A drag of the seam between board and chat moves it once, where the hand rests or lets go, not at whatever
   pixel the drag passed. */
const { mobile } = useDevice();
// None on this computer: its agents spend the reader's own harness's allowance, which nothing here meters (local/agents/).
// None with no account connected either (every fresh sandbox): the column would say "nowhere has room" about accounts
// that don't exist. The same rule the chat's own rail stands on (capacityMemory.ts), so mid-read it holds only where it
// last had figures.
const capacityRail = useCapacityRail();
const usageHere = computed(() => !mobile.value && !chatRailOnScreen.value && !computerAgents.value && capacityRail.value);
// The focused chat's account, marked in Usage left as the one the reader typing beside it is spending (ChatSideRail's rule).
const chat = useChat();
const mine = computed((): CapacityMine => {
    const { selection } = chat.active.value;
    return { provider: selection.provider.value, account: selection.account.value };
});

/* WITHOUT A WALLPAPER THE BOARD LIES ON THE CHAT'S OWN SURFACE, not the darker canvas: beside the docked chat the two read as
   one page. On that card ground a card steps toward the overlay (by day toward the paper's cream) rather than resting at
   the colour it lies on (styles.css `.ground-card`), the way the chat's own rows do, so it keeps its edge. A wallpaper
   draws its picture on the board instead (skins/wallpapers.css). */
const { wallpaper } = useWallpaper();
const plain = computed(() => wallpaper.value === `none`);

/* THE DESKTOP APP'S SUPER+SPACE (`?shellChat=`, through /chat) opens a blank draft in the chat beside the board. No message
   is sent and no agent starts until the person presses Send. */
useShellChatLink(() => {
    const draft = draftConversation();
    showChat();
    summonChat({ kind: `reveal`, verb: `show`, entries: [draft], focus: draft.conversationId, caret: true });
    // A cold route mounts the pane after this component; ask for the caret once that message box exists.
    void nextTick(focusComposer);
});
</script>

<template>
    <div class="flex h-full min-h-0 flex-col" :class="{ 'ground-card bg-card': plain }">
        <AgentsView class="min-h-0 flex-1" :with-corner="usageHere">
            <template v-if="usageHere" #corner="{ crowded }">
                <!-- A reveal column of its own, so the board's opening plays its rows from its top, as its own reveal does, rather than
                     as more of Finished's cards. -->
                <!-- Frosted glass over the board's picture rather than a slab on it (2026-12-21, the owner), with the pinned prompt's
                     soft lift under it (chat.css), since cards dissolve above it as the answer does under that. -->
                <ChatCapacityRail
                    :mine="mine"
                    :fold="crowded"
                    data-reveal-column
                    class="rounded-2xl border border-line bg-card/70 backdrop-blur-xl backdrop-saturate-150 shadow-[0_1px_2px_rgb(var(--ui-shadow-tint)/0.25),0_8px_24px_-10px_rgb(var(--ui-shadow-tint)/0.5)]"
                />
            </template>
        </AgentsView>
    </div>
</template>
