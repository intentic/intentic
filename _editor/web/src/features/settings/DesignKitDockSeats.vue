<!-- The design kit's working dock: three lines sharing the one place over a message box, one that opens out into all it stands for, with nothing behind their presses. -->
<script setup lang="ts">
import { Button } from "@intentic/ui";
import { ref } from "vue";
import ChatDock from "../chat/panel/dock/ChatDock.vue";
import ChatDockLine from "../chat/panel/dock/ChatDockLine.vue";
import ChatDockList from "../chat/panel/dock/ChatDockList.vue";
import { provideDock } from "../chat/panel/dock/dockSeats";
import type { LeftPick } from "../chat/panel/leftOpen/leftAnswers";
import LeftOpenPicks from "../chat/panel/leftOpen/LeftOpenPicks.vue";

const { name } = defineProps<{ name: string }>();
provideDock(() => `design-kit-${name}`);
const listed = [`Is the staging key still in use?`, `Should old exports be deleted?`, `Is the new logo final?`];
const picked = ref<Readonly<Record<string, LeftPick>>>({ [listed[0]!]: `yes` });
</script>

<template>
    <div class="flex flex-col gap-2">
        <ChatDock joined>
            <ChatDockLine seat="ask" about="store" icon="comments" tone="ask" title="Which store should the cache use?" prose opens="Answer">
                <template #actions>
                    <Button size="small" thumb tier="boring">Redis</Button>
                    <Button size="small" thumb tier="boring">SQLite</Button>
                </template>
                <template #tail>
                    <ChatDockList count="1/3" header="Needs you">
                        <ul class="grid gap-y-2 px-(--chat-card-inset) pb-3 @lg:grid-cols-[minmax(0,1fr)_auto]">
                            <li v-for="question in listed" :key="question" class="grid items-center gap-1 @lg:col-span-full @lg:grid-cols-subgrid">
                                <span class="text-xs" :class="picked[question] ? `text-muted` : `text-content`">{{ question }}</span>
                                <LeftOpenPicks
                                    :picks="[`yes`, `no`, `decide`, `skip`]"
                                    :picked="picked[question]"
                                    :label="question"
                                    @pick="picked = { ...picked, [question]: $event }"
                                />
                            </li>
                        </ul>
                    </ChatDockList>
                </template>
            </ChatDockLine>
            <ChatDockLine seat="land" about="work" icon="git-branch" tone="done" title="Ready to land">
                <template #meta><span>9 files</span></template>
                <template #actions>
                    <Button size="small" thumb tier="boring">Review</Button>
                    <Button size="small" thumb tier="accent" tone="success"><Icon name="check" />Land</Button>
                </template>
            </ChatDockLine>
            <ChatDockLine seat="running" about="server" icon="spinner" spin tone="busy" title="Preview server">
                <template #meta>4m</template>
                <template #actions><Button size="small" thumb tier="boring">Stop</Button></template>
            </ChatDockLine>
        </ChatDock>
        <div class="ui-field-shell relative rounded-2xl border-line-strong bg-overlay p-4 text-sm text-subtle shadow-lg">
            Or answer in your own words…
        </div>
    </div>
</template>
