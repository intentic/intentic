<!-- The looks a line of markup reaches for most, each under the name to ask for it by (`drawn-roles` refuses them spelled out). -->
<script setup lang="ts">
import { Divider, DropZone, Icon, Meter, ProgressRing, SectionHeader, StandsAs, ui } from "@intentic/ui";

const TONES = [`success`, `warning`, `danger`, `info`, `neutral`, `primary`] as const;
const DISCS = [`2xs`, `xs`, `sm`, `md`, `lg`, `xl`, `2xl`] as const;
const METERS = [`accent`, `muted`, `success`, `warning`, `danger`] as const;
</script>

<template>
    <section class="flex w-full max-w-3xl flex-col gap-4">
        <SectionHeader label="Drawn once" :heading="2" />
        <dl class="grid grid-cols-[6rem_minmax(0,1fr)] items-center gap-x-4 gap-y-4 text-xs text-muted [&_dt]:font-mono [&_dt]:text-2xs [&_dt]:text-subtle">
            <dt>ui.dot</dt>
            <dd class="m-0 flex flex-wrap items-center gap-4">
                <span v-for="tone in TONES" :key="tone" class="flex items-center gap-1.5"><span :class="ui.dot({ tone })" />{{ tone }}</span>
                <span class="flex items-center gap-1.5"><span :class="ui.dot({ hollow: true, size: `md` })" />hollow</span>
                <span class="flex items-center gap-1.5"><span :class="ui.dot({ tone: `primary`, size: `md`, live: true })" />live</span>
            </dd>
            <dt>&lt;StandsAs&gt;</dt>
            <dd class="m-0 flex flex-wrap items-center gap-4">
                <StandsAs tone="success" word="running" />
                <StandsAs tone="warning" word="needs a restart" />
                <StandsAs tone="info" word="starting" busy />
            </dd>
            <dt>ui.disc</dt>
            <dd class="m-0 flex flex-wrap items-center gap-3">
                <span v-for="size in DISCS" :key="size" :class="ui.disc({ size, tone: `primary` })"><Icon name="check" /></span>
                <span v-for="tone in TONES" :key="tone" :class="ui.disc({ tone })"><Icon name="info-circle" /></span>
                <span :class="ui.disc({ tone: `success`, solid: true })"><Icon name="check" /></span>
                <span :class="ui.disc({ square: true, size: `lg` })"><Icon name="desktop" /></span>
                <span :class="ui.disc({ plate: true })"><Icon name="plus" /></span>
                <span :class="ui.disc({ film: true, size: `lg` })"><Icon name="play" /></span>
            </dd>
            <dt>ui.token · output</dt>
            <dd class="m-0 flex min-w-0 flex-col items-start gap-2">
                <span class="flex flex-wrap items-center gap-2">
                    <code :class="ui.token()">pnpm install</code><code :class="ui.token({ tone: `content` })">src/main.ts</code
                    ><span :class="ui.token({ words: true })">TypeScript</span><kbd class="ui-keycap">Ctrl</kbd>
                </span>
                <pre :class="ui.output(`w-full`)">error: port 5173 is already in use</pre>
            </dd>
            <dt>ui.textButton</dt>
            <dd class="m-0 flex flex-wrap items-center gap-4">
                <button type="button" :class="ui.textButton()">link</button>
                <button v-for="tone in [`quiet`, `subtle`, `warning`, `danger`, `content`] as const" :key="tone" type="button" :class="ui.textButton({ tone })">{{ tone }}</button>
                <span>a sentence with <button type="button" :class="ui.textButton({ inline: true })">inline</button> in it</span>
                <button type="button" :class="ui.textButton({ tone: `content`, dotted: true })">dotted</button>
            </dd>
            <dt>ui.iconButton</dt>
            <dd class="m-0 flex flex-wrap items-center gap-3">
                <button type="button" :class="ui.iconButton()" aria-label="at rest"><Icon name="cog" /></button>
                <button type="button" :class="ui.iconButton({ on: true })" aria-label="on"><Icon name="cog" /></button>
                <button type="button" :class="ui.iconButton({ float: true, round: true })" aria-label="float"><Icon name="times" /></button>
                <button v-for="solid in [`ink`, `accent`, `danger`] as const" :key="solid" type="button" :class="ui.iconButton({ size: `xl`, round: true, solid })" :aria-label="solid">
                    <Icon name="microphone" />
                </button>
            </dd>
            <dt>ui.menuRow</dt>
            <dd class="m-0 flex max-w-56 flex-col">
                <button type="button" :class="ui.menuRow()"><Icon name="pencil" />Rename</button>
                <button type="button" :class="ui.menuRow({ on: true })"><Icon name="check" />Picked</button>
                <button type="button" :class="ui.menuRow({ tone: `danger` })"><Icon name="trash" />Delete</button>
            </dd>
            <dt>ui.value</dt>
            <dd class="m-0"><button type="button" :class="ui.value()"><span class="text-sm text-content">Every Tuesday at 11:07</span></button></dd>
            <dt>&lt;Meter&gt;</dt>
            <dd class="m-0 flex flex-wrap items-center gap-4"><Meter v-for="tone in METERS" :key="tone" class="w-24" :tone :value="0.6" /></dd>
            <dt>&lt;ProgressRing&gt;</dt>
            <dd class="m-0 flex flex-wrap items-center gap-4">
                <ProgressRing :value="60" :size="20" />
                <span class="flex items-center gap-1.5"><ProgressRing :value="undefined" :size="20" />a wait nobody can measure</span>
            </dd>
            <dt>&lt;Divider&gt;</dt>
            <dd class="m-0 flex flex-col gap-3">
                <Divider word="or" />
                <Divider at="start" word="Earlier" />
                <Divider at="end" tone="accent" word="New" />
            </dd>
            <dt>ui.region</dt>
            <dd class="m-0"><div :class="ui.region({ tone: `warning` })">A part of a page that belongs to a state: rows, a form, a choice.</div></dd>
            <dt>surfaces</dt>
            <dd class="m-0 flex flex-wrap items-stretch gap-4">
                <div class="ui-card p-3">ui-card</div>
                <button type="button" class="ui-card ui-card-press p-3">ui-card-press</button>
                <div class="ui-panel p-3">ui-panel</div>
                <div class="ui-glass rounded-lg p-3">ui-glass</div>
            </dd>
            <dt>&lt;DropZone&gt;</dt>
            <dd class="relative m-0 h-28"><DropZone label="Drop to attach" /></dd>
        </dl>
    </section>
</template>
