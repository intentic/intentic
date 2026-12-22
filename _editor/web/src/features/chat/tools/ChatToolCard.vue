<script setup lang="ts">
import { linkedConversationHref, openLinkedSubagent } from "../../../models/fleet/linkedSubagent";
import { type IconName, formatElapsed, StatusBadge } from "@intentic/ui";
import { computed, inject, ref, watch } from "vue";
import type { AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import type { TranscriptTool } from "@intentic/sandbox-contract/events/transcript";
import { useChatSurface } from "../../../models/conversations/tools/chatToolSurface";
import { TRANSCRIPT_HOLD } from "../transcript/useStickToBottom";
import ChatCodeBody from "../transcript/ChatCodeBody.vue";
import ChatFoldClamp from "../transcript/ChatFoldClamp.vue";
import ChatDocumentBody from "../transcript/cards/ChatDocumentBody.vue";
import ChatToolDiff from "./ChatToolDiff.vue";
import ChatCommandBody from "./shell/ChatCommandBody.vue";
import ShellTokens from "./shell/ShellTokens.vue";
import { present, readableToolName } from "./toolPresentation";
import { subagentView } from "./subagentCard";
import ChildWait from "../../../parts/fleet/ChildWait.vue";
import { useT } from "@intentic/ui/i18n";
import { useAudience } from "../../../app/useAudience";
import { plainToolWords } from "../../../lib/toolWords/toolWords";

// One tool call: per-tool facts (icon, summary, output shape, default-open) come from the presentation
// registry (toolPresentation.ts); this component renders them and owns fold/open-in-workspace. Everything that
// leaves the card comes from the injected surface (chatToolSurface.ts), so a published conversation with no
// surface has nothing to click.

const t = useT();
const { maker } = useAudience();

const props = defineProps<{
    tool: TranscriptTool;
    // Whether the turn this card belongs to is still streaming: the only state in which the card may animate.
    live: boolean;
}>();

const view = computed(() => present(props.tool));
const running = computed(() => props.tool.status === `pending` || props.tool.status === `in_progress`);
const failed = computed(() => props.tool.status === `failed`);

// A call that never reported back reads `in_progress` but is frozen; it must not keep spinning.
const unfinished = computed(() => running.value && !props.live);

// Header glyph: the spinner only while genuinely in flight, a clock once left unfinished, else the registry's
// icon for the tool, quiet unless the call failed: the same glyph on every row says nothing worth a colour.
const statusIcon = computed<{ name: IconName; spin: boolean; class: string }>(() => {
    if (running.value && props.live) {
        return { name: `spinner`, spin: true, class: `text-link` };
    }
    if (unfinished.value) {
        return { name: `clock`, spin: false, class: `text-subtle` };
    }
    return { name: view.value.icon, spin: false, class: failed.value ? `text-danger` : `text-subtle` };
});

// What the call itself produced.
const hasOutput = computed(
    () => view.value.document !== undefined || view.value.diffs.length > 0 || view.value.images.length > 0 || view.value.body !== undefined,
);

// What a delegation folds beside its own output: the child's calls (carried, or counted by a transcript page and
// fetched on the press), its thinking, and a backgrounded child's report before the result lands.
const hasDelegation = computed(
    () =>
        props.tool.thinking !== undefined ||
        (props.tool.children?.length ?? 0) > 0 ||
        (props.tool.nested ?? 0) > 0 ||
        waits.value !== undefined ||
        report.value !== undefined,
);

// A shell call read into its pieces (shell/shellOutput.ts). A developer's row IS its command, coloured and past its
// leading `cd`, in place of the tool's name: the line says it is shell, and the name said nothing else.
const shell = computed(() => (view.value.body?.kind === `command` ? view.value.body.shell : undefined));
const commandLine = computed(() =>
    maker.value || view.value.delegates || shell.value === undefined || shell.value.tokens.length === 0 ? undefined : shell.value.tokens,
);

// How long a settled call took, once that is long enough to matter.
const took = computed(() => {
    const { startedAt, endedAt } = props.tool;
    return startedAt === undefined || endedAt === undefined || endedAt - startedAt < 1000 ? undefined : formatElapsed((endedAt - startedAt) / 1000);
});

// Whether there's anything to fold: an output-less call shows just its header.
const hasContent = computed(() => hasOutput.value || hasDelegation.value);

// Output fold, mirroring the turn's Thinking block: the registry picks the default (open while running or
// failed); a manual toggle overrides it for the session.
const outputOverride = ref<boolean>();
const isOpen = computed(() => outputOverride.value ?? view.value.defaultOpen);

// The header the reader pressed stays where it is while the output opens below it (useStickToBottom's hold); with no
// scroller to hold it in (a published page), the fold just turns.
const hold = inject(TRANSCRIPT_HOLD, (_element, change) => change());
const toggleOpen = (event: MouseEvent): void => {
    hold(event.currentTarget, () => {
        outputOverride.value = !isOpen.value;
    });
};

// The card's clickable location chip: the first workspace file this call touches. Not a command's: the files the daemon
// found it wrote (produced-documents.ts) are the turn's documents, listed under its answer, and the header is the
// command, which a press should not swap for one of its outputs.
const location = computed(() => (props.tool.category === `execute` ? undefined : props.tool.locations?.[0]));

// Everything this card can lead to, from whoever is showing it. In the app, each card offers its own chat's
// shell/browser; on a published conversation, nothing.
const surface = useChatSurface();
const openFile = surface.openFile;
// A picture opens in the conversation's viewer where there is one, else as a file.
const viewPicture = surface.viewPicture ?? (openFile === undefined ? undefined : (_toolId: string, path: string) => openFile(path));
const pictureHint = computed(() =>
    surface.viewPicture !== undefined ? t(`chat.chatToolCard.viewLarger`) : openFile === undefined ? undefined : t(`chat.words.openFile`),
);

// A delegation's own calls, when the page counted them (`nested`) instead of carrying them. Read on the press that
// would draw them, so reopening a conversation full of delegations costs the cards and not their runs; a record that
// no longer holds them answers empty, and the card folds open onto nothing.
const fetched = ref<TranscriptTool[]>();
const children = computed(() => props.tool.children ?? fetched.value ?? []);

// Whether the card would draw a delegation's calls and hasn't got them. Watched rather than hung off `toggleOpen`,
// which would miss both a card that opens with no press (failed, still running) and one held open while a settled turn
// replaces its carried children with a count.
const needsChildren = computed(() => isOpen.value && props.tool.children === undefined && (props.tool.nested ?? 0) > 0);
watch(
    needsChildren,
    (needs) => {
        if (!needs || fetched.value !== undefined || surface.toolChildren === undefined) {
            return;
        }
        // Marked in flight before the await, so a press while one is outstanding can't fire a second read.
        fetched.value = [];
        void surface.toolChildren(props.tool.id).then((calls) => (fetched.value = calls));
    },
    { immediate: true },
);

// The shell behind a command card: an agent's Bash runs in a real tmux session, no longer tabbed into the
// strip, so this is where watching (and asking "what's it doing") happens. Only for command-shaped cards with
// a recorded shell.
const agentTerminal = computed(() => (view.value.body?.kind === `command` ? surface.commandTerminal?.() : undefined));

// The browser behind a browser card, through a different door: jumps to the Browsers area with that session
// selected. Every browser tool gets it, since a click or fill is worth watching even without a returned picture.
const agentBrowser = computed(() => (props.tool.name.toLowerCase().startsWith(`browser `) ? surface.commandBrowser?.() : undefined));

// The subagent this call started, whichever mechanism started it: one the runtime ran in-process, or one the sandbox
// spawned as a conversation of its own. Both are drawn alike, from what the turn recorded brought up to date by the
// roster (subagentCard.ts). Shows progress and spend while it runs, its conclusion once it stops, the only signal a
// backgrounded one has.
const started = computed(() => subagentView(props.tool.id, props.tool.subagent, surface.subagent, props.live));
const subagent = computed(() => started.value?.subagent);
const subagentLive = computed(() => started.value?.working === true);
// What it waits on before it starts, drawn; its summary then is the sandbox's word to the parent agent, not a report.
const waits = computed(() => started.value?.waits);
const report = computed(() => (subagent.value?.status === `pending` ? undefined : subagent.value?.summary));
// A call that starts a subagent is named as the subagent it starts, not as the door it came through (`Agent`, the spawn
// tool, a shell's `agents spawn`).
// A maker is told what the call does ("Reading a file"), not which tool it was ("Read"); a command's own text is left for
// the fold, since a header line of shell is the thing that reads as code.
const name = computed(() => {
    if (view.value.delegates) {
        return maker.value ? t(`chat.toolWords.helperName`) : t(`shared.subagent`);
    }
    // A developer reads the tool, but an MCP wire id (`mcp__subagents__wait`) as words; the id stays the name's title.
    // A command the agent described is said in its words.
    if (maker.value && props.tool.category === `execute` && props.tool.description !== undefined) {
        return props.tool.description;
    }
    return maker.value
        ? plainToolWords({ name: props.tool.name, target: props.tool.target, category: props.tool.category }, { file: false })
        : (readableToolName(props.tool.name) ?? props.tool.name);
});
// The id behind a name said as words, under the pointer: what a developer greps the logs or the server's docs for.
const rawName = computed(() => (maker.value || name.value === props.tool.name ? undefined : props.tool.name));
const target = computed(() =>
    commandLine.value !== undefined || (maker.value && props.tool.category === `execute`) ? undefined : props.tool.target,
);
// The row above the fold, in reading order: what type it runs as, then what it was asked to do.
const subagentTitle = computed(() => [subagent.value?.agentType, subagent.value?.description].filter(Boolean).join(` · `));
// The quiet numbers line: tokens are the child's own spend, worth stating since the parent's cost readout
// doesn't include them yet.
const subagentFacts = computed<string[]>(() => {
    const child = subagent.value;
    if (child === undefined) {
        return [];
    }
    return [
        ...(subagentLive.value && child.lastTool !== undefined ? [child.lastTool] : []),
        ...(child.toolUses !== undefined && child.toolUses > 0 ? [t(`chat.chatToolCard.toolUses`, { count: child.toolUses }, child.toolUses)] : []),
        ...(child.tokens !== undefined && child.tokens > 0 ? [t(`chat.chatToolCard.kiloTokens`, { count: Math.round(child.tokens / 1000) })] : []),
    ];
});

// The row already says this diff's file and line counts: the call's one diff, on the path the row shows, and whole. Paths
// are compared by their tail, since a row may show a path relative to the workspace and the diff carry it absolute.
const namesDiff = (diff: { readonly path: string; readonly truncated?: boolean }): boolean => {
    const shown = target.value ?? location.value?.path;
    return (
        view.value.diffs.length === 1 &&
        diff.truncated !== true &&
        shown !== undefined &&
        (diff.path.endsWith(shown) || shown.endsWith(diff.path))
    );
};

// Whether something earlier in the row already pushed to its far edge (the facts, the clock, the summary, a live door),
// so the subagent door only claims that edge itself when nothing else did.
const trailerTaken = computed(
    () =>
        (subagentFacts.value.length > 0 && subagentLive.value) ||
        unfinished.value ||
        Boolean(view.value.summary) ||
        took.value !== undefined ||
        (agentTerminal.value !== undefined && surface.watchTerminal !== undefined) ||
        (agentBrowser.value !== undefined && surface.watchBrowser !== undefined),
);

// Where the card's door leads: the subagent's own work, shown in the chat. A spawned one's is its conversation, which is
// also an address (a modified click opens its page); an in-process one's is its transcript, shown in the column of the
// conversation whose turn ran it. A surface with no chat (a published page) offers no door.
const subagentDoor = computed<{ readonly href: string | undefined; readonly label: string } | undefined>(() => {
    const seen = started.value;
    if (seen === undefined) {
        return undefined;
    }
    // A task handed to a linked sandbox: its conversation is over there, at an address of that sandbox's, which the roster's
    // row names.
    if (seen.subagent.kind === `linked`) {
        const session = surface.subagent?.(seen.id);
        const far = session === undefined ? undefined : linkedConversationHref(session);
        return far === undefined ? undefined : { href: far, label: t(`chat.chatToolCard.openItThere`, { sandbox: session?.linked?.sandbox ?? `` }) };
    }
    const spawned = seen.subagent.kind === `spawned`;
    const href = spawned ? surface.conversationRoute?.(seen.id) : undefined;
    if (href === undefined && surface.openSubagent === undefined) {
        return undefined;
    }
    return { href, label: spawned ? t(`chat.chatToolCard.openItsConversation`) : t(`chat.chatToolCard.openItsTranscript`) };
});

// A plain click shows the subagent in the chat; a modified one on an address is left to the browser (a new tab or
// window). Where the chat cannot show it, an address is routed like any in-app link.
const openSubagent = (event: MouseEvent): void => {
    const seen = started.value;
    const route = subagentDoor.value?.href;
    // Already answered: a popped-out window routes every in-app link to the app's own window first.
    if (event.defaultPrevented || seen === undefined) {
        return;
    }
    if (route !== undefined && (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)) {
        return;
    }
    // Opened where it runs, in a window of its own: this chat stays on this sandbox.
    if (seen.subagent.kind === `linked`) {
        event.preventDefault();
        const session = surface.subagent?.(seen.id);
        if (session !== undefined) {
            openLinkedSubagent(session);
        }
        return;
    }
    if (surface.openSubagent !== undefined) {
        event.preventDefault();
        surface.openSubagent({ id: seen.id, kind: seen.subagent.kind });
        return;
    }
    if (route !== undefined && surface.navigate !== undefined) {
        event.preventDefault();
        surface.navigate(route);
    }
};
</script>

<template>
    <div class="flex flex-col gap-0.5">
        <!-- Folded cards keep their target visible in muted text. A phone's row is 32px rather than its 16px line, and its
             presses fill it (ChatToolGroup's row says why). -->
        <div class="group/tool flex min-w-0 items-center gap-1.5 text-2xs text-muted max-md:min-h-8">
            <!-- Header doubles as the fold toggle when there's output, same chevron as the turn's Thinking block; an output-less call keeps a plain header. -->
            <!-- The fold's chevron stands in the column's mark box (chat.css `.chat-mark`), where a notice's glyph and a card's
                 icon stand; the call's own glyph and name then start on the hang, where the material it opens starts too. -->
            <!-- The mark box's 2px margin plus the row's 6px gap is the column's mark gap (--chat-mark-gap), kept in one flat
                 group so the name's no-wrap boundary still stands directly beside the elastic target. -->
            <!-- A command's row is its command line, which then takes the row's elastic width and truncates; the whole of it
                 is the press, since there is no name left to press. -->
            <button
                v-if="hasContent"
                type="button"
                class="flex items-center gap-1.5 self-stretch whitespace-nowrap transition-colors hover:text-content"
                :class="commandLine ? 'min-w-0 flex-1 text-left' : 'shrink-0'"
                :aria-expanded="isOpen"
                @click="toggleOpen"
            >
                <span class="chat-mark mr-0.5"><Icon :name="isOpen ? 'chevron-down' : 'chevron-right'" class="text-2xs" /></span>
                <Icon v-bind="statusIcon" class="text-2xs" />
                <span v-if="commandLine" class="min-w-0 truncate font-mono" :title="tool.name"><ShellTokens :tokens="commandLine" /></span>
                <span v-else class="font-medium" :class="failed ? 'text-danger' : 'text-muted'" :title="rawName">{{ name }}</span>
            </button>
            <template v-else>
                <!-- Kept as one protected flex item too: chat messages inherit `overflow-wrap: anywhere`. An empty mark box
                     keeps a call with nothing to open on the same edge as one with a chevron. -->
                <span class="flex shrink-0 items-center gap-1.5 whitespace-nowrap">
                    <span class="chat-mark mr-0.5" aria-hidden="true"></span>
                    <Icon v-bind="statusIcon" class="text-2xs" />
                    <span class="font-medium" :class="failed ? 'text-danger' : 'text-muted'" :title="rawName">{{ name }}</span>
                </span>
            </template>
            <!-- Who it delegated to and what it asked for, in the slot a path would take; a sentence, not mono. -->
            <span v-if="subagentTitle" class="min-w-0 truncate">{{ subagentTitle }}</span>
            <!-- Document cards show the title while keeping the path in the header. -->
            <span v-else-if="view.document" class="min-w-0 truncate">{{ view.document.title }}</span>
            <!-- Clickable only where there's a workspace to open it in; published to the public it's plain text. -->
            <button
                v-else-if="location && openFile"
                type="button"
                class="min-w-0 self-stretch truncate font-mono transition-colors hover:text-content hover:underline"
                v-tooltip.top="t(`chat.words.openFile`)"
                @click="openFile(location.path, location.line)"
            >
                {{ target ?? location.path }}
            </button>
            <span v-else-if="location || target" class="min-w-0 truncate font-mono">{{ target ?? location?.path }}</span>
            <!-- Working in the background while the parent moved on: why this card can sit unfinished for minutes. -->
            <StatusBadge
                v-if="subagent?.background === true && subagentLive"
                variant="neutral"
                size="xs"
                :label="t(`chat.chatToolCard.background`)"
                class="shrink-0"
            />
            <!-- The delegate itself reports being stuck on a permission or question; the one live state worth shouting. -->
            <StatusBadge
                v-if="subagentLive && subagent?.status === `blocked`"
                variant="warning"
                loud
                size="xs"
                :label="t(`chat.chatToolCard.needsInput`)"
                class="shrink-0"
            />
            <!-- Collapsed calls keep their result or pending clock visible. -->
            <!-- What the child is doing and has spent, since its own result summary can't report the thing it's still waiting on. -->
            <span v-if="subagentFacts.length > 0 && subagentLive" class="ml-auto flex shrink-0 items-center gap-2 tabular-nums text-subtle">
                <span v-for="fact in subagentFacts" :key="fact">{{ fact }}</span>
            </span>
            <span v-else-if="unfinished" class="ml-auto shrink-0 text-subtle">{{ t(`chat.chatToolCard.interrupted`) }}</span>
            <span v-else-if="view.summary" class="ml-auto shrink-0 tabular-nums" :class="failed ? 'text-danger' : 'text-subtle'">{{
                view.summary
            }}</span>
            <span
                v-if="took"
                class="shrink-0 text-subtle tabular-nums"
                :class="{ 'ml-auto': !unfinished && !view.summary && !(subagentFacts.length > 0 && subagentLive) }"
                >{{ view.summary ? `· ${took}` : took }}</span
            >
            <!-- Attach to the command's shell while it's genuinely in flight ("what's it doing right now"), hover-only once settled so a quiet transcript stays quiet; faint under a thumb, which has no hover to find it with. -->
            <button
                v-if="agentTerminal && surface.watchTerminal"
                type="button"
                class="flex shrink-0 items-center self-stretch transition hover:text-content max-md:min-w-8 max-md:justify-center"
                :class="[
                    running && live ? '' : 'opacity-0 group-hover/tool:opacity-100 pointer-coarse:opacity-40',
                    { 'ml-auto': !unfinished && !view.summary && !took },
                ]"
                v-tooltip.top="t(`chat.words.watchTerminal`)"
                :aria-label="t(`chat.words.watchTerminal`)"
                @click="surface.watchTerminal(agentTerminal)"
            >
                <Icon name="desktop" class="text-2xs" />
            </button>
            <!-- The same door, onto the live page instead of the live shell. -->
            <button
                v-if="agentBrowser && surface.watchBrowser"
                type="button"
                class="flex shrink-0 items-center self-stretch transition hover:text-content max-md:min-w-8 max-md:justify-center"
                :class="[
                    running && live ? '' : 'opacity-0 group-hover/tool:opacity-100 pointer-coarse:opacity-40',
                    { 'ml-auto': !unfinished && !view.summary && !took },
                ]"
                v-tooltip.top="t(`chat.chatToolCard.watchBrowser`)"
                :aria-label="t(`chat.chatToolCard.watchBrowser`)"
                @click="surface.watchBrowser(agentBrowser)"
            >
                <Icon name="globe" class="text-2xs" />
            </button>
            <!-- The third door: the subagent's own work, shown in the chat; an address as well for a spawned one. -->
            <!-- At the row's far edge, where every other row keeps its trailing controls, unless something before it already took it. -->
            <component
                :is="subagentDoor.href === undefined ? `button` : `a`"
                v-if="subagentDoor"
                :href="subagentDoor.href"
                :type="subagentDoor.href === undefined ? `button` : undefined"
                class="flex shrink-0 items-center self-stretch transition-colors hover:text-content max-md:min-w-8 max-md:justify-center"
                :class="{ 'ml-auto': !trailerTaken }"
                v-tooltip.top="subagentDoor.label"
                :aria-label="subagentDoor.label"
                @click="openSubagent($event)"
            >
                <Icon name="users" class="text-2xs" />
            </component>
        </div>
        <template v-if="isOpen">
            <!-- What the child concluded (its own last words, or the tail of what it printed). -->
            <ChildWait
                v-if="waits !== undefined"
                :wait="waits"
                :provider="(subagent?.provider as AgentProvider | undefined) ?? `claude`"
                class="chat-inset ml-[var(--chat-hang)] px-2.5 py-1.5"
            />
            <p
                v-if="report"
                class="chat-inset ml-[var(--chat-hang)] px-2.5 py-1.5 text-2xs leading-relaxed whitespace-pre-wrap"
                :class="subagent?.error ? 'text-danger' : 'text-muted'"
            >
                {{ report }}
            </p>
            <!-- A sub-agent's own thinking, grouped on its card rather than merged into the parent turn's. -->
            <pre
                v-if="tool.thinking"
                class="chat-inset ml-[var(--chat-hang)] max-h-40 overflow-auto px-2.5 py-1.5 font-sans text-2xs leading-relaxed whitespace-pre-wrap text-muted italic"
                >{{ tool.thinking }}</pre>
            <!-- A sub-agent's nested transcript, indented under the delegation so the whole run reads as one unit; recursive. -->
            <div v-if="children.length" class="ml-[var(--chat-hang)] flex flex-col gap-1">
                <ChatToolCard v-for="child in children" :key="child.id" :tool="child" :live="live" />
            </div>
            <!-- Agent output is re-minted from the workspace in-app when needed. -->
            <component
                :is="viewPicture ? 'button' : 'div'"
                v-for="image in view.images"
                :key="image.path"
                :type="viewPicture ? 'button' : undefined"
                class="chat-inset ml-[var(--chat-hang)] overflow-hidden text-left"
                v-tooltip.top="pictureHint"
                @click="viewPicture?.(tool.id, image.path)"
            >
                <img
                    v-if="surface.imageUrl(image.path)"
                    :src="surface.imageUrl(image.path)"
                    :alt="image.path"
                    class="max-h-80 w-full object-contain"
                />
                <span v-else class="block px-2 py-1 font-mono text-2xs text-subtle">{{ image.path }}</span>
            </component>
            <!-- What the call wrote for the reader, above the machine-facing halves: a whole markdown file is drawn as prose, not as the diff it arrived as. -->
            <ChatDocumentBody v-if="view.document" :document="view.document" :titled="false" max-height="32rem" class="ml-[var(--chat-hang)]" />
            <ChatToolDiff
                v-for="diff in view.diffs"
                :key="diff.path"
                :path="diff.path"
                :old-text="diff.oldText"
                :new-text="diff.newText"
                :truncated="diff.truncated"
                :openable="openFile !== undefined"
                :bare="namesDiff(diff)"
                @open="openFile?.(diff.path)"
            />
            <!-- Body shape chosen by the registry: `command` shows the invocation above its output like a terminal; `files` turns a path listing into navigable rows. -->
            <ChatCommandBody
                v-if="view.body?.kind === 'command'"
                :shell="view.body.shell"
                :description="maker ? undefined : tool.description"
                :open-file="openFile"
            />
            <ChatFoldClamp
                v-else-if="view.body?.kind === 'files'"
                :lines="view.body.entries.length"
                class="chat-inset ml-[var(--chat-hang)] overflow-hidden"
            >
                <div class="flex flex-col p-1.5">
                    <component
                        :is="openFile ? 'button' : 'div'"
                        v-for="(entry, index) in view.body.entries"
                        :key="`${entry.path}:${entry.line ?? ''}:${index}`"
                        :type="openFile ? 'button' : undefined"
                        class="flex items-baseline gap-1.5 rounded-md px-1.5 py-0.5 text-left font-mono text-2xs text-content transition-colors"
                        :class="openFile && 'hover:bg-overlay hover:text-content'"
                        v-tooltip.top="openFile ? t(`chat.words.openFile`) : undefined"
                        @click="openFile?.(entry.path, entry.line)"
                    >
                        <span class="truncate">{{ entry.path }}</span>
                        <span v-if="entry.line" class="shrink-0 text-subtle">:{{ entry.line }}</span>
                    </component>
                    <span v-if="view.body.hidden" class="px-1 py-0.5 text-2xs text-subtle">{{
                        t(`chat.chatToolCard.more`, { hidden: view.body.hidden })
                    }}</span>
                </div>
            </ChatFoldClamp>
            <!-- A Read's contents: syntax-highlighted with a line-number gutter, the same highlighter as the workspace viewer. -->
            <ChatCodeBody v-else-if="view.body?.kind === 'code'" :code="view.body.code" :lang="view.body.lang" :first-line="view.body.firstLine" />
            <ChatFoldClamp v-else-if="view.body" :lines="view.body.text.split('\n').length" class="chat-inset ml-[var(--chat-hang)] overflow-hidden">
                <pre class="px-2.5 py-1.5 break-words whitespace-pre-wrap" :class="failed ? 'text-danger' : 'text-content'">{{ view.body.text }}</pre>
            </ChatFoldClamp>
        </template>
    </div>
</template>
