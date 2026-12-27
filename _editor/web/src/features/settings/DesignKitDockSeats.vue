<!-- The design kit's working dock: three lines sharing the one place over a message box, with nothing behind their presses. -->
<script setup lang="ts">
import { Button } from "@intentic/ui";
import ChatDock from "../chat/panel/dock/ChatDock.vue";
import ChatDockLine from "../chat/panel/dock/ChatDockLine.vue";
import { provideDock } from "../chat/panel/dock/dockSeats";

const { name } = defineProps<{ name: string }>();
provideDock(() => `design-kit-${name}`);
</script>

<template>
    <div class="flex flex-col gap-2">
        <ChatDock joined>
            <ChatDockLine seat="ask" about="store" icon="comments" tone="ask" title="Which store should the cache use?" prose opens="Answer">
                <template #actions>
                    <Button size="small" thumb tier="boring">Redis</Button>
                    <Button size="small" thumb tier="boring">SQLite</Button>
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
