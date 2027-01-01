<!-- Dev-only page (behind `import.meta.env.DEV`) showing every shared component, state and scale together so drift between them is visible on one screen. -->
<script setup lang="ts">
import {
    AnchoredOverlay,
    Await,
    Avatar,
    BarChart,
    Beacon,
    BrandMark,
    Button,
    type ButtonLook,
    Card,
    ChangeStatusMark,
    Checkbox,
    ChoiceRows,
    CoachMark,
    Code,
    CodeField,
    ConfirmDialog,
    CopyButton,
    DeviceDetail,
    DeviceEnvironmentRow,
    DeviceRunLog,
    diffMark,
    DiffStat,
    DisclosureRow,
    EmptyState,
    FilterBar,
    Fold,
    FoldMark,
    InfoDialog,
    InfoHint,
    InfoTable,
    InlineRename,
    MarkdownDocument,
    Modal,
    Notice,
    Page,
    PageAction,
    PageHeader,
    Picker,
    type PickerOption,
    ProgressRing,
    ProseField,
    ResponsiveOverlay,
    Row,
    RowGroup,
    RowNote,
    SandboxResourcesDialog,
    SandboxVerbs,
    ScrollFrame,
    SearchBar,
    Section,
    SectionHeader,
    SegmentedControl,
    SkeletonRows,
    StatStrip,
    StatusBadge,
    StatusTally,
    type StatusVariant,
    type Tone,
    toneDot,
    toneHover,
    toneInk,
    tonePlate,
    toneTint,
    toneWash,
    ui,
    useTextSize,
    useTheme,
    Verdict,
} from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { ref } from "vue";
import { ARROW, BOX_FADED, BOX_GOOD } from "../../components/explainerAtoms";
import { useSkin } from "../../skins/useSkin";
import HintLanes from "../../components/hint/HintLanes.vue";
import WakeKit from "../chat/wake/WakeKit.vue";
import DesignKitAssistants from "./DesignKitAssistants.vue";
import DesignKitDock from "./DesignKitDock.vue";
import DesignKitRoles from "./DesignKitRoles.vue";
import { KIT_MASTHEAD, KIT_PAIRINGS, KIT_PORTS, KIT_SANDBOXES, kitFileVerbs } from "./designKitDevices";

const { scheme } = useTheme();
const { setLook } = useSkin();
const t = useT();
const { textSize, setTextSize } = useTextSize();

// Each band is a [name, sample] pair: the name is what a call site types, the sample is what it gets.
const TEXT_SIZES = [`text-4xs`, `text-3xs`, `text-2xs`, `text-xs`, `text-sm`, `text-base`, `text-lg`, `text-xl`] as const;
const RADII = [`rounded-xs`, `rounded-sm`, `rounded-md`, `rounded-lg`, `rounded-xl`, `rounded-2xl`] as const;
// Spelled out per swatch: Tailwind only emits a class it can see, so `bg-${name}` would purge to nothing.
const ROLE_COLORS = [
    { name: `canvas`, swatch: `bg-canvas` },
    { name: `card`, swatch: `bg-card` },
    { name: `overlay`, swatch: `bg-overlay` },
    { name: `line`, swatch: `bg-line` },
    { name: `line-strong`, swatch: `bg-line-strong` },
    { name: `content`, swatch: `bg-(--color-content)` },
    { name: `muted`, swatch: `bg-muted` },
    { name: `subtle`, swatch: `bg-subtle` },
    { name: `faint`, swatch: `bg-faint` },
    { name: `link`, swatch: `bg-link` },
    { name: `accent`, swatch: `bg-accent` },
    { name: `danger`, swatch: `bg-danger` },
    { name: `success`, swatch: `bg-success` },
    { name: `warning`, swatch: `bg-warning` },
    { name: `info`, swatch: `bg-info` },
] as const;
const SERIES = [
    { name: `series-1`, swatch: `bg-series-1` },
    { name: `series-2`, swatch: `bg-series-2` },
    { name: `series-3`, swatch: `bg-series-3` },
    { name: `series-4`, swatch: `bg-series-4` },
    { name: `series-5`, swatch: `bg-series-5` },
    { name: `series-other`, swatch: `bg-series-other` },
] as const;
const MODAL_SIZES = [`sm`, `md`, `lg`, `xl`, `full`] as const;
const READ_WIDTHS = [`max-w-read-xs`, `max-w-read-sm`, `max-w-read`, `max-w-read-lg`] as const;
const POP_WIDTHS = [`w-pop-sm`, `w-pop`, `w-pop-lg`] as const;
// share is what matters: these clamp a panel's growth relative to the viewport, not an absolute height.
const PANEL_HEIGHTS = [
    { name: `h-panel`, value: `60dvh`, share: 60 },
    { name: `h-panel-lg`, value: `72dvh`, share: 72 },
    { name: `h-panel-xl`, value: `85dvh`, share: 85 },
    { name: `h-figure`, value: `min(26rem, 50dvh)`, share: 50 },
] as const;
// The kit's six tones (tone.ts); a StatusBadge's variant is one of them.
const KIT_WAITING = { state: `waiting`, since: Date.now(), retry: undefined } as const;
const TONES: readonly Tone[] = [`success`, `danger`, `warning`, `info`, `neutral`, `primary`];
const STATUS_VARIANTS: readonly StatusVariant[] = TONES;

// One ref per stateful part, mirroring how each surface tracks its own flag.
const modalSize = ref<(typeof MODAL_SIZES)[number]>(`md`);
// Left open: a closed disclosure row shows nothing that could have drifted.
const kitRail = ref(true);
const kitDrawer = ref(true);
const kitBefore = ref(false);

const modalOpen = ref(false);
const confirmOpen = ref(false);
const anchoredOpen = ref(false);
const responsiveOpen = ref(false);
const resourcesOpen = ref(false);
const anchoredTrigger = ref<HTMLButtonElement | null>(null);
const coachOpen = ref(false);
const coachTrigger = ref<HTMLButtonElement | null>(null);
const responsiveTrigger = ref<HTMLButtonElement | null>(null);
const segment = ref(`all`);
const SEGMENTS = [{ label: `All`, value: `all`, badge: 12 }, { label: `Mine`, value: `mine` }, { label: `Failing`, value: `bad`, badge: 2, tone: `danger` as const }];
// How many a part holds is a quiet number; a tone puts it on the plate, for what waits on a person there. A badge of 0 draws nothing.
const PARTS = [
    { label: `Jobs`, value: `Jobs`, badge: 31 },
    { label: `Instructions`, value: `Instructions` },
    { label: `Tools`, value: `Tools`, badge: 3, tone: `info` as const },
    { label: `Finishing`, value: `Finishing`, badge: 0 },
];
const part = ref(`Jobs`);
const posture = ref(`full`);
const POSTURES = [{ value: `full`, title: `Full control`, note: `Agents do what the work needs.` }, { value: `observe`, title: `Observe`, note: `Agents only look.` }];
const picked = ref<string | undefined>(`sonnet`);
const query = ref(``);
const denseQuery = ref(`needle`);
const bandQuery = ref(``);
const matchCase = ref(false);
const filter = ref(``);
const prose = ref(`A paragraph typed into the writing field.`);
// Three renames side by side: one that saves, one with nothing to write to, one that always refuses, so the
// failure state (field stays open, name still typed) is on screen next to the states it has to match.
const renamed = ref(`radarsu-intentic`);
const renamedRefused = ref(`claude-max`);
const saveRename = async (name: string): Promise<void> => {
    await new Promise((settle) => setTimeout(settle, 600));
    renamed.value = name;
};
const refuseRename = async (): Promise<void> => {
    await new Promise((settle) => setTimeout(settle, 600));
    throw new Error(`The sandbox is offline.`);
};
const source = ref(`export const greet = (who: string): string => \`hello \${who}\`;\n`);
// Held as a pair: `stored` is what drives the status line, so the demo needs a saved copy too.
const NOTE = `## A note\n\nClick a line and type. The block you are in shows its markup; the rest stay clean.\n\n- Enter opens the next item\n- Enter on an empty one ends the list\n- [ ] and a task box is a task box\n`;
const note = ref(NOTE);
const noteOnDisk = ref(NOTE);
const POLICY = `# Safety policy\n\nAsk before anything that **deletes**, and before pushing to \`main\`.\n`;
const policy = ref(POLICY);
const policyOnDisk = ref(POLICY);

// Order is the rank; the last rows are tones on a tier (button.ts). `when` is the rule button-tiers holds call sites to.
const BUTTON_TIERS: readonly { name: string; spelling: string; when: string; props: ButtonLook }[] = [
    { name: `Gilded`, spelling: `tier="loud" gilded`, when: `The one press that moves the workspace up a version.`, props: { tier: `loud`, gilded: true } },
    { name: `Loud`, spelling: `tier="loud"`, when: `The page's one paid or turn-it-on step.`, props: { tier: `loud` } },
    { name: `Accent`, spelling: `tier="accent"`, when: `Completes what this surface is open for: submit, the yes to a question asked, the way forward from a failure or an empty list. One at a time.`, props: { tier: `accent` } },
    { name: `Boring`, spelling: `tier="boring"`, when: `A tool used when the reader chooses (scan, clean, rebuild, open, add), and the alternatives beside the accent one.`, props: { tier: `boring` } },
    { name: `Quiet`, spelling: `tier="quiet"`, when: `Leaves, cancels, dismisses, goes back, shows or hides.`, props: { tier: `quiet` } },
    { name: `Danger`, spelling: `tier="accent" tone="danger"`, when: `Confirms a removal.`, props: { tier: `accent`, tone: `danger` } },
    { name: `Quiet danger`, spelling: `tier="quiet" tone="danger"`, when: `Starts a removal, which then asks.`, props: { tier: `quiet`, tone: `danger` } },
    { name: `Warning`, spelling: `tier="accent" tone="warning"`, when: `A risky step: abort, export with secrets.`, props: { tier: `accent`, tone: `warning` } },
    { name: `Success`, spelling: `tier="accent" tone="success"`, when: `Ships work: land, commit.`, props: { tier: `accent`, tone: `success` } },
];

const COUNTS = [
    { label: `running`, value: 3, variant: `success` as StatusVariant },
    { label: `stopped`, value: 1, variant: `neutral` as StatusVariant },
    { label: `need attention`, value: 2, variant: `danger` as StatusVariant },
];
const STATS = [
    { label: `Packages`, value: `12` },
    { label: `Lines of code`, value: `48.1k`, note: `excluding tests` },
    { label: `With tests`, value: `9 of 12` },
];
const BARS = [
    { label: `_editor/web`, value: 412 },
    { label: `_sandbox/sandbox`, value: 288 },
    { label: `_editor/ui`, value: 164 },
    { label: `_platform/api`, value: 96 },
];
const PICKER_OPTIONS = [
    { value: `sonnet`, label: `Claude Sonnet 5`, description: `The standing model` },
    { value: `opus`, label: `Claude Opus 5`, description: `For the hard ones` },
    { value: `haiku`, label: `Claude Haiku 5` },
];
// Hinted variant, beside the plain one above: options taught on the row itself, built for access tiers.
const PICKER_HINTED = [
    { value: `viewer`, label: `Viewer`, icon: `eye`, hint: `Can watch everything, agents, chats, files. Can't change anything.` },
    {
        value: `collaborator`,
        label: `Collaborator`,
        icon: `users`,
        hint: `Can drive agents and review work. Landing and publishing become requests.`,
    },
    { value: `maintainer`, label: `Maintainer`, icon: `wrench`, hint: `Can ship and operate: land work, approve drafts, use the terminal.` },
] as const satisfies readonly PickerOption[];
const pickedTier = ref(`collaborator`);
</script>

<template>
    <Page width="full">
        <PageHeader title="Design kit" description="Every shared part, every state, and the scales they are drawn from.">
            <template #actions>
                <SegmentedControl
                    :model-value="scheme"
                    :options="[
                        { label: `Light`, value: `light` },
                        { label: `Dark`, value: `dark` },
                    ]"
                    @update:model-value="setLook"
                />
                <SegmentedControl
                    :model-value="textSize"
                    :options="[
                        { label: `Compact`, value: `compact` },
                        { label: `Comfortable`, value: `default` },
                        { label: `Large`, value: `large` },
                    ]"
                    @update:model-value="setTextSize"
                />
            </template>
        </PageHeader>

        <div class="flex flex-col gap-10 pb-16">
            <DesignKitRoles />
            <DesignKitAssistants />
            <DesignKitDock />
            <WakeKit />
            <section class="flex flex-col gap-4">
                <SectionHeader label="Type scale" :heading="2" />
                <RowGroup>
                    <Row v-for="name in TEXT_SIZES" :key="name" :title="name">
                        <template #meta><span :class="name">The quick brown fox jumps</span></template>
                    </Row>
                </RowGroup>
            </section>

            <section class="flex flex-col gap-4">
                <SectionHeader label="Role colours" :heading="2" />
                <p class="text-xs text-muted">These flip between light and dark. Reach for these before any numbered step.</p>
                <div class="flex flex-wrap gap-3">
                    <div v-for="role in ROLE_COLORS" :key="role.name" class="flex flex-col items-center gap-1">
                        <span class="h-10 w-20 rounded-md border border-line" :class="role.swatch"></span>
                        <span class="text-3xs text-subtle">{{ role.name }}</span>
                    </div>
                </div>
            </section>

            <section class="flex flex-col gap-4">
                <SectionHeader label="Chart series" :heading="2" />
                <p class="text-xs text-muted">Assign a slot to a thing once, never by rank. Slot order is part of the contrast guarantee.</p>
                <div class="flex flex-wrap gap-3">
                    <div v-for="slot in SERIES" :key="slot.name" class="flex flex-col items-center gap-1">
                        <span class="h-10 w-20 rounded-md" :class="slot.swatch"></span>
                        <span class="text-3xs text-subtle">{{ slot.name }}</span>
                    </div>
                </div>
            </section>

            <section class="flex flex-col gap-4">
                <SectionHeader label="Radii" :heading="2" />
                <div class="flex flex-wrap gap-3">
                    <div v-for="name in RADII" :key="name" class="flex flex-col items-center gap-1">
                        <span class="h-12 w-12 border border-line-strong bg-overlay" :class="name"></span>
                        <span class="text-3xs text-subtle">{{ name }}</span>
                    </div>
                </div>
            </section>

            <section class="flex flex-col gap-4">
                <SectionHeader label="Widths and heights" :heading="2" />
                <p class="text-xs text-muted">
                    Each carries its own viewport clamp, which is the half a hand-written width forgets. Narrow the window and watch them stop.
                </p>
                <div class="flex flex-col gap-2">
                    <!-- `w-full` under the cap, or a max-width on an empty box measures nothing and draws nothing. -->
                    <div v-for="name in READ_WIDTHS" :key="name" class="flex items-center gap-3">
                        <span class="w-32 shrink-0 text-3xs text-subtle">{{ name }}</span>
                        <span :class="[toneTint(`primary`, `strong`, `block h-4 w-full rounded border`), name]"></span>
                    </div>
                    <div v-for="name in POP_WIDTHS" :key="name" class="flex items-center gap-3">
                        <span class="w-32 shrink-0 text-3xs text-subtle">{{ name }}</span>
                        <span :class="[toneTint(`info`, `strong`, `block h-4 rounded border`), name]"></span>
                    </div>
                    <div v-for="name in MODAL_SIZES" :key="name" class="flex items-center gap-3">
                        <span class="w-32 shrink-0 text-3xs text-subtle">Modal {{ name }}</span>
                        <span
                            :class="[
                                toneTint(`success`, `strong`, `block h-4 rounded border`),
                                {
                                    'w-modal-sm': name === `sm`,
                                    'w-modal': name === `md`,
                                    'w-modal-lg': name === `lg`,
                                    'w-modal-xl': name === `xl`,
                                    'w-modal-full': name === `full`,
                                },
                            ]"
                        ></span>
                    </div>
                    <div v-for="height in PANEL_HEIGHTS" :key="height.name" class="flex items-center gap-3">
                        <span class="w-32 shrink-0 text-3xs text-subtle">{{ height.name }}</span>
                        <span :class="toneTint(`warning`, `strong`, `block h-4 rounded border`)" :style="{ width: `${height.share}%` }"></span>
                        <span class="text-3xs text-subtle">{{ height.value }}</span>
                    </div>
                </div>
            </section>

            <section class="flex flex-col gap-4">
                <SectionHeader label="Tones" :heading="2" />
                <p class="text-xs text-muted">
                    Six tones, named for what a state means rather than its colour, and one helper for each way a tone is drawn. A tinted box is
                    `strong` when it should be read and `soft` when it only belongs to a state; its rim width, radius and ink stay the caller's.
                </p>
                <div class="overflow-x-auto">
                    <table class="w-full min-w-[46rem] border-separate border-spacing-x-3 border-spacing-y-2 text-left">
                        <thead>
                            <tr class="font-mono text-3xs text-subtle">
                                <th class="font-normal"></th>
                                <th class="font-normal">toneInk</th>
                                <th class="font-normal">toneDot</th>
                                <th class="font-normal">toneWash</th>
                                <th class="font-normal">toneTint strong</th>
                                <th class="font-normal">toneTint soft</th>
                                <th class="font-normal">tonePlate</th>
                                <th class="font-normal">toneHover</th>
                            </tr>
                        </thead>
                        <tbody class="align-middle text-xs">
                            <tr v-for="tone in TONES" :key="tone">
                                <td class="font-medium text-content">{{ tone }}</td>
                                <td><span :class="toneInk(tone)">a status word</span></td>
                                <td><span :class="toneDot(tone, `block size-2 rounded-full`)"></span></td>
                                <td><span :class="toneWash(tone, `grid size-6 place-items-center rounded-full`)"><Icon name="check" /></span></td>
                                <td><span :class="toneTint(tone, `strong`, `block rounded-md border px-2 py-1 text-content`)">to be read</span></td>
                                <td><span :class="toneTint(tone, `soft`, `block rounded-md border px-2 py-1 text-content`)">belongs to it</span></td>
                                <td><span :class="tonePlate(tone, `inline-block min-w-4 rounded-full px-1 text-center text-2xs`)">3</span></td>
                                <td>
                                    <button type="button" :class="toneHover(tone, `cursor-pointer rounded-md px-2 py-1 text-muted`)">
                                        point here
                                    </button>
                                </td>
                            </tr>
                        </tbody>
                    </table>
                </div>
                <p class="text-xs text-muted">A diff's three marks are tones with a fixed meaning, the same in prose, a table or a document.</p>
                <div class="flex flex-wrap items-center gap-4 text-xs text-content">
                    <span
                        >Words <span :class="diffMark(`added`)">added</span>, <span :class="diffMark(`removed`)">removed</span> and
                        <span :class="diffMark(`changed`)">changed</span> inline.</span
                    >
                    <span :class="diffMark(`added`, `rule`, `pl-2`)">an added row</span>
                    <span :class="diffMark(`removed`, `rule`, `pl-2`)">a removed row</span>
                    <span :class="diffMark(`changed`, `rule`, `pl-2`)">a changed row</span>
                </div>
            </section>

            <section class="flex flex-col gap-4">
                <SectionHeader label="Notice" :heading="2" />
                <p class="text-xs text-muted">
                    The app's one message box: a quiet card whose glyph carries the tone. `:of` when the message is data, the slot when the view wrote it: both wear the same box.
                </p>
                <div class="flex max-w-read-lg flex-col gap-2">
                    <Notice :of="{ tone: `danger`, title: `Couldn't reach the sandbox.`, detail: `fetch failed: ECONNREFUSED 127.0.0.1:6480` }" />
                    <Notice :of="{ tone: `warning`, title: `Two files are still unsaved.` }" />
                    <Notice :of="{ tone: `info`, title: `A newer version installs when you quit.` }" />
                    <Notice
                        :of="{
                            tone: `danger`,
                            title: `The push was rejected.`,
                            detail: `non-fast-forward`,
                            action: { label: `Retry`, run: () => {} },
                        }"
                        dismiss-label="Dismiss"
                    />
                    <Notice tone="info">
                        The authored case: a sentence with <b>emphasis</b> and a <code class="ui-code">token</code> in it, which no model of plain
                        strings can carry.
                    </Notice>
                    <Notice tone="warning" icon="clock">An icon override, for when the glyph says something the tone does not.</Notice>
                </div>
                <p class="text-xs text-muted">
                    Sizes: `xs` inside a list or popover, `sm` a strip in a narrow column, `md` the default, `lg` a page's own banner. `#actions` holds
                    the view's own buttons, and wraps them under the sentence when the column is narrow.
                </p>
                <div class="flex max-w-read-lg flex-col gap-2">
                    <Notice tone="warning" size="xs">Showing the first 500 matches only.</Notice>
                    <Notice tone="warning" icon="clock" size="sm">
                        Two hours left on the free plan this month.
                        <template #actions><Button size="small" tier="quiet">Billing</Button></template>
                    </Notice>
                    <Notice tone="info" size="md">The default size.</Notice>
                    <Notice tone="danger" size="lg">The deployment engine is unreachable.</Notice>
                </div>
            </section>

            <section class="flex flex-col gap-4">
                <SectionHeader label="EmptyState" :heading="2" />
                <p class="text-xs text-muted">
                    What a surface shows in place of its content: nothing yet, a read that failed, a wait. The fill is the caller's (flex-1, h-full, an
                    overlay's inset-0); `panel` for a pane or tab, `page` for the whole of one.
                </p>
                <div class="grid grid-cols-1 gap-3 md:grid-cols-2">
                    <Card class="h-56 p-0">
                        <EmptyState icon="eye" title="Nothing to preview yet." line="Start a dev server in the terminal and it shows here." class="h-full">
                            <template #actions><Button size="small" tier="boring" label="Preview an address" /></template>
                        </EmptyState>
                    </Card>
                    <Card class="h-56 p-0">
                        <EmptyState tone="danger" title="The file could not be read." line="EACCES: permission denied" class="h-full" />
                    </Card>
                    <Card class="h-56 p-0">
                        <EmptyState icon="spinner" spin role="status" title="Looking for terminals…" class="h-full" />
                    </Card>
                    <Card class="h-56 p-0">
                        <EmptyState icon="robot" size="page" title="No working copy to show." line="The agent was archived; its work stays on its branch." class="h-full">
                            <template #actions>
                                <Button tier="accent" size="small" label="See changes" />
                                <Button size="small" tier="boring" label="Back to the shared workspace" />
                            </template>
                        </EmptyState>
                    </Card>
                </div>
            </section>

            <section class="flex flex-col gap-4">
                <SectionHeader label="Containers" :heading="2" />
                <p class="text-xs text-muted">
                    Card is the box. ScrollFrame is the box that scrolls itself: it owns the contract, so a view never writes one. A docked pane that
                    fills a region the shell already framed wants neither.
                </p>
                <div class="flex flex-wrap items-start gap-4">
                    <Card class="w-64"><p class="text-xs text-content">A card. Padding and radius come from the density tokens.</p></Card>
                    <Card dashed class="w-64"><p class="text-xs text-muted">A dashed card: the empty state.</p></Card>
                    <!-- `grow` needs a fixed-height flex parent, or the frame sizes to content and the wrapper's height is inert. -->
                    <div class="flex h-56 w-72 flex-col">
                        <ScrollFrame grow title="ScrollFrame" description="Header stays, body scrolls">
                            <div class="flex flex-col gap-2 p-3">
                                <p v-for="line in 12" :key="line" class="text-xs text-muted">Body line {{ line }}</p>
                            </div>
                        </ScrollFrame>
                    </div>
                </div>
            </section>

            <section class="flex flex-col gap-4">
                <SectionHeader label="Rows" :heading="2" />
                <div class="grid gap-4 md:grid-cols-2">
                    <Await :of="{ state: `ready`, data: undefined, refreshing: false, refreshError: undefined }" imprint="kit.rows">
                        <RowGroup label="States">
                            <Row title="Plain row" description="A title and its description" />
                            <Row title="With facts" description="Facts are muted and never focusable">
                                <template #meta><span class="text-2xs text-subtle">3 files</span><DiffStat :additions="12" :deletions="4" /></template>
                            </Row>
                            <Row title="With a control" description="Actions carry their own hit area">
                                <template #control><Button size="small" tier="boring" label="Open" /></template>
                            </Row>
                            <Row title="Navigational" description="Interactive, with a chevron" interactive chevron />
                            <!-- What a setting means, where its name cannot say it: drawn, and opened on the name. -->
                            <Row title="Explained on its name">
                                <template #hint>
                                    <HintLanes title="One line, then its drawing" :lanes="[{ steps: [{ text: `What happens` }, { text: `What it leads to`, tone: `good` }] }]" />
                                </template>
                                <template #control><Button size="small" tier="boring" label="Open" /></template>
                            </Row>
                        </RowGroup>
                    </Await>
                    <!-- The same region waiting: the States group as it last looked here, until then its fallback. -->
                    <Await :of="KIT_WAITING" imprint="kit.rows">
                        <template #fallback><RowGroup label="Loading"><SkeletonRows :rows="4" description control /></RowGroup></template>
                    </Await>
                    <!-- Default `#below` is full-width; `indent` starts it under the row's name, for a block rather than a continuing sentence. -->
                    <RowGroup label="Below: flush, and indented">
                        <Row icon="sitemap" title="Flush" description="The default: the block starts at the group's edge">
                            <template #below><p class="text-2xs text-muted">A sentence continuing the description wants this.</p></template>
                        </Row>
                        <Row indent icon="credit-card" title="Indented" description="Starts under the row's name, no rule beside it">
                            <template #below>
                                <Verdict tone="content" value="10" unit="of 40 turns judged simple" evidence="4 down-routed · 2 vetoed" />
                            </template>
                        </Row>
                    </RowGroup>
                </div>

                <!-- What opens in place, and the one motion it has: a head pressed over its rows, and a press of its own at a list's
                     foot, whose first rows are drawn either way and stay where they are. -->
                <SectionHeader label="Fold" density="dense" :heading="3" />
                <div class="grid items-start gap-4 md:grid-cols-2">
                    <Fold class="rounded-xl border border-line bg-card" head="gap-2 px-3 py-2 text-xs font-medium text-content" body="flex flex-col gap-1 px-3 pb-3">
                        <template #head><span>Can wait</span><span class="text-2xs tabular-nums text-subtle">3</span></template>
                        <template #default="{ open }">
                            <template v-if="open"><p v-for="at in 3" :key="at" class="text-2xs text-muted">Row {{ at }}, uncovered by the fold's own edge</p></template>
                        </template>
                    </Fold>
                    <Fold v-slot="{ open, press }" class="rounded-xl border border-line bg-card p-3" body="flex flex-col gap-1">
                        <p v-for="at in open ? 5 : 2" :key="at" class="text-2xs text-muted">Row {{ at }}</p>
                        <button v-bind="press" :class="ui.textButton({ tone: `quiet`, size: `xs` }, `self-start`)"><FoldMark :open="open" />{{ open ? `Fewer` : `3 more` }}</button>
                    </Fold>
                </div>

                <!-- compact is <RowGroup>'s default; dense is the navigator rail, comfortable a card's masthead. -->
                <SectionHeader label="Tiers, and the lines that are not rows" density="dense" :heading="3" />
                <div class="grid gap-4 md:grid-cols-3">
                    <RowGroup v-for="tier in [`comfortable`, `compact`, `dense`] as const" :key="tier" :density="tier" :label="tier">
                        <!-- Mark size comes from the `#lead` slot's `mark`, not a literal number, so the columns can't drift apart. -->
                        <Row title="A record" description="Its mark is the tier's">
                            <template #lead="{ mark }"><BrandMark :size="mark" name="GitHub" icon="github" /></template>
                        </Row>
                        <SkeletonRows :rows="1" />
                        <RowNote>A sentence on the group's surface.</RowNote>
                        <RowNote variant="action" label="Add one" />
                        <RowNote variant="empty">Nothing here yet.</RowNote>
                    </RowGroup>
                </div>

                <!-- Show each disclosure shape with its hit area and body. -->
                <SectionHeader label="Disclosure rows" density="dense" :heading="3" />
                <div class="grid gap-4 md:grid-cols-2">
                    <RowGroup label="hit=header · body=rail">
                        <DisclosureRow v-model:open="kitRail" title="A turn that failed" description="Claude · from discord">
                            <template #lead><Icon name="sparkles" class="text-xs text-link" /></template>
                            <template #meta><span>4m 2s</span><span>2h ago</span></template>
                            <template #below>
                                <p class="font-mono text-2xs text-subtle">14:02:11 · error · rate limited</p>
                            </template>
                        </DisclosureRow>
                        <DisclosureRow title="Closed, for the chevron's other angle">
                            <template #lead><Icon name="cog" class="text-xs text-subtle" /></template>
                            <template #below><span>unused</span></template>
                        </DisclosureRow>
                        <DisclosureRow title="With verbs" description="Facts, then verbs, then the chevron, always last">
                            <template #meta><span>2h ago</span></template>
                            <template #control><Button size="small" tier="boring" label="Copy" /></template>
                        </DisclosureRow>
                        <DisclosureRow title="Nothing behind it" description="disabled: no arrow, no hover, no tab stop" disabled>
                            <template #lead><Icon name="box" class="text-xs text-subtle" /></template>
                        </DisclosureRow>
                    </RowGroup>

                    <RowGroup label="hit=pair · body=drawer">
                        <DisclosureRow v-model:open="kitDrawer" body="drawer" hit="pair" :toggle-label="t(`a11yKit.toggleDetails`)">
                            <template #lead><Icon name="wrench" class="text-sm text-subtle" /></template>
                            <!-- The link underline follows its text, not the full row. -->
                            <template #title>
                                <a href="#" class="block w-fit max-w-full hover:text-link hover:underline">A headline that navigates</a>
                            </template>
                            <template #description>press this line and the row opens; press the name and it navigates</template>
                            <template #control><Button size="small" tier="boring" label="Run" /></template>
                            <template #below>
                                <p class="text-xs text-muted">A drawer takes the full width and no surface of its own: one row, one wash.</p>
                            </template>
                        </DisclosureRow>
                        <DisclosureRow v-model:open="kitBefore" body="drawer">
                            <!-- Selection stays beside, not inside, the row toggle. -->
                            <template #before><Checkbox :model-value="true" binary size="small" class="ml-4" :aria-label="t(`a11yKit.selectRow`)" /></template>
                            <template #title>With a #before selection column</template>
                            <template #meta><StatusBadge variant="success" label="pass" size="xs" /></template>
                            <template #below><p class="text-xs text-muted">The tick narrows the next run; the row opens the story.</p></template>
                        </DisclosureRow>
                    </RowGroup>
                </div>
            </section>

            <!-- Shown here since the desktop app's Devices view (which opens on the same masthead and list) can't be opened in a browser. -->
            <section class="flex flex-col gap-4">
                <SectionHeader label="A device's masthead and its sandboxes" :heading="2" />
                <DeviceEnvironmentRow v-bind="KIT_MASTHEAD" />
                <Section :label="t(`ui.devicePage.sandboxes`)">
                    <div class="flex flex-col">
                        <DeviceDetail :pairings="KIT_PAIRINGS" :ports="KIT_PORTS" :sandboxes="KIT_SANDBOXES">
                            <!-- One ⋯ per card: the container's verbs, then what this machine does for the sandbox. -->
                            <template #actions="{ group }">
                                <SandboxVerbs
                                    :name="group.title"
                                    :compact="true"
                                    :container="group.sandbox !== undefined"
                                    :running="group.sandbox?.running === true"
                                    :extra="kitFileVerbs(group)"
                                />
                            </template>
                            <!-- The one switch left on a line, at the end of a port's note: the layout to check when it wraps. -->
                            <template #port="{ port }">
                                <Button
                                    v-if="port.state !== `mirrored`"
                                    size="small"
                                    tier="quiet"
                                    class="-my-1"
                                    :label="port.state === `ignored` ? `Mirror it` : `Don't mirror it`"
                                />
                            </template>
                        </DeviceDetail>
                    </div>
                </Section>
                <DeviceRunLog
                    :lines="[`intentic: pulling ghcr.io/intentic/sandbox:stable`, `intentic: recreating the container`, `ready`]"
                    :running="true"
                    note="Running on that device: it keeps going even if you leave this page."
                />
            </section>

            <section class="flex flex-col gap-4">
                <SectionHeader label="Badges and marks" :heading="2" />
                <!-- A tag: no box, the tone's glyph and quiet words; the thing's own glyph where there is one; loud, the dot lit. -->
                <div v-for="loud in [false, true]" :key="`${loud}`" class="flex flex-wrap items-center gap-x-4 gap-y-2" data-kit="tags">
                    <StatusBadge v-for="variant in STATUS_VARIANTS" :key="variant" :variant="variant" :label="variant" size="xs" :loud="loud" />
                </div>
                <div class="flex flex-wrap items-center gap-x-4 gap-y-2">
                    <StatusBadge variant="neutral" icon="download" label="installed" size="xs" />
                    <StatusBadge variant="neutral" icon="git-branch" label="main" size="xs" verbatim />
                    <StatusBadge variant="warning" icon="question-circle" label="question" size="xs" loud />
                </div>
                <div class="flex flex-wrap items-center gap-4">
                    <span class="flex items-center gap-2"
                        ><ChangeStatusMark status="modified" /><span class="text-xs text-content">modified</span></span
                    >
                    <span class="flex items-center gap-2"><ChangeStatusMark status="added" /><span class="text-xs text-content">added</span></span>
                    <span class="flex items-center gap-2"
                        ><ChangeStatusMark status="deleted" /><span class="text-xs text-content">deleted</span></span
                    >
                    <DiffStat :additions="128" :deletions="42" />
                    <Beacon />
                    <Beacon size="sm" />
                    <ProgressRing :value="41" :size="24" />
                    <ProgressRing :value="86" :size="24" />
                    <Avatar :size="28" name="Ada Lovelace" />
                    <BrandMark :size="28" name="GitHub" icon="github" />
                    <CopyButton text="copied from the design kit" label="Copy" />
                    <!-- A hover card draws its idea rather than telling it: a figure built with explainerAtoms, few words. -->
                    <InfoHint label="What this is" wide
                        ><span class="flex items-center gap-1.5 rounded-lg border border-line-subtle bg-canvas/60 p-3"><span :class="BOX_FADED"><Icon name="align-left" />A paragraph</span><Icon name="arrow-right" :class="ARROW" /><span :class="BOX_GOOD"><Icon name="sitemap" />A picture of it</span></span></InfoHint
                    >
                    <InfoDialog title="The long version">
                        <p class="text-sm text-content">The click-to-open sibling of the hint: headings, lists, several paragraphs, selectable.</p>
                    </InfoDialog>
                </div>
            </section>

            <section class="flex flex-col gap-4">
                <SectionHeader label="Hover labels" :heading="2" />
                <p class="text-xs text-muted">A string is a word or two. Anything more is a Tip: a short title, figures as rows, one short note.</p>
                <div class="flex flex-wrap items-center gap-3">
                    <Button data-kit-tip="label" size="small" tier="boring" v-tooltip.top="`Archive`">Label</Button>
                    <Button data-kit-tip="keys" size="small" tier="boring" v-tooltip.top="{ title: `Previous`, keys: `Shift+Enter` }">Key cap</Button>
                    <Button
                        data-kit-tip="figures"
                        size="small"
                        tier="boring"
                        v-tooltip.top="{
                            title: `Memory low`,
                            tone: `warning`,
                            rows: [
                                { label: `In RAM`, value: `7.4 GiB` },
                                { label: `Swapped`, value: `4.1 GiB` },
                                { label: `Limit`, value: `18.0 GiB` },
                                { label: `Reserved`, value: `6.0 GiB` },
                            ],
                        }"
                        >Figures</Button
                    >
                    <Button
                        data-kit-tip="note"
                        size="small"
                        tier="boring"
                        v-tooltip.bottom="{ title: `Delete all`, rows: [{ label: `Agents`, value: 12 }, { label: `Branches`, value: 12, tone: `danger` }], note: `Can't be undone` }"
                        >Rows and note</Button
                    >
                    <Button data-kit-tip="brief" size="small" tier="boring" v-tooltip.bottom="{ title: `Starts now`, tone: `warning`, note: `Risk: slowdown, killed processes` }"
                        >Title and note</Button
                    >
                    <Button
                        data-kit-tip="ways"
                        size="small"
                        tier="boring"
                        v-tooltip.bottom="{ title: `Inbox`, note: `mail.test`, ways: [{ label: `Unpin`, press: `Double-click` }, { label: `Close`, press: `Middle-click` }] }"
                        >Ways</Button
                    >
                </div>
            </section>

            <section class="flex flex-col gap-4">
                <SectionHeader label="Figures" :heading="2" />
                <p class="text-xs text-muted">
                    Four shapes that look alike in a list of names and are not: a tally line, a stat strip, a bar chart, and a verdict.
                </p>
                <StatusTally :items="COUNTS" />
                <StatStrip :items="STATS" />
                <!-- No container or margin of its own; the caller supplies both, on a card or inside a row's #below alike. -->
                <div class="flex flex-wrap items-start gap-x-10 gap-y-4">
                    <Verdict size="lg" tone="success" value="25%" unit="of command output removed" />
                    <Verdict tone="success" value="↓12%" unit="searches per turn" detail="±3.1pp (95%)" evidence="329 taught · 94 cold" />
                    <Verdict tone="muted" value="Off" unit="not being measured" />
                    <Verdict size="xs" tone="content" value="↑2%" unit="searches before the first file" />
                </div>
                <div class="max-w-read-lg"><BarChart :items="BARS" /></div>
                <div class="max-w-read-lg">
                    <InfoTable
                        :headers="[``, `Card`, `ScrollFrame`]"
                        :rows="[
                            [`Scrolls itself`, `no`, `yes`],
                            [`Has a header`, `no`, `optional`],
                            [`Draws its own edges`, `yes`, `yes`],
                            [`Use for`, `a box of content`, `a panel with a body`],
                        ]"
                    />
                </div>
            </section>

            <section class="flex flex-col gap-4">
                <SectionHeader label="Controls" :heading="2" />

                <!-- Every tier in every state, one grid, since the differences are only checkable side by side. -->
                <div class="overflow-x-auto">
                    <table class="w-full min-w-[34rem] border-separate border-spacing-x-3 border-spacing-y-2 text-left">
                        <thead>
                            <tr class="text-2xs uppercase tracking-wide text-subtle">
                                <th class="font-medium">Tier</th>
                                <th class="font-medium">Default (page, dialog)</th>
                                <th class="font-medium">Small (rows, toolbars)</th>
                                <th class="font-medium">Disabled</th>
                                <th class="font-medium">Working</th>
                            </tr>
                        </thead>
                        <tbody class="align-middle">
                            <tr v-for="tier in BUTTON_TIERS" :key="tier.name">
                                <td class="whitespace-nowrap text-2xs text-muted">
                                    <span class="font-medium text-content">{{ tier.name }}</span>
                                    <span class="ml-1 font-mono text-3xs text-subtle">{{ tier.spelling }}</span><span class="block max-w-64 whitespace-normal text-3xs text-subtle">{{ tier.when }}</span>
                                </td>
                                <td><Button v-bind="tier.props" label="Apply now" /></td>
                                <td><Button v-bind="tier.props" label="Apply now" size="small" /></td>
                                <td><Button v-bind="tier.props" label="Apply now" size="small" :disabled="true" /></td>
                                <td><Button v-bind="tier.props" label="Apply now" size="small" :loading="true" /></td>
                            </tr>
                        </tbody>
                    </table>
                </div>
                <p class="max-w-read text-2xs text-subtle">
                    Disabled is a flat plate with no rim, not a fade — a 0.6 fade of a 10% tint is a 6% tint and the control disappears, and every
                    live tier here draws a hairline, so a filled box without one is a shape nothing live can wear. Working keeps the tier it had: a
                    button that repaints itself as unavailable the instant it is pressed is answering the wrong question.
                </p>

                <!-- Shown beside the button since a hand-styled `<button>` usually means the alternative wasn't visible. -->
                <div class="flex flex-wrap items-center gap-4">
                    <button type="button" :class="ui.iconButton()" :aria-label="t(`a11yKit.settingsButton`)"><Icon name="cog" class="text-xs" /></button>
                    <button type="button" :class="ui.textButton()">ui.textButton() — will navigate</button>
                    <button type="button" :class="ui.textButton({ tone: `quiet` })"><Icon name="eye" />{ tone: "quiet" } — acts in place</button>
                    <button type="button" :class="ui.textButton({ tone: `danger` })">{ tone: "danger" } — removes</button>
                    <button type="button" :class="ui.chip()"><Icon name="filter" />ui.chip()</button>
                    <button type="button" :class="ui.chip({ on: true })"><Icon name="filter" />ui.chip({ on: true })</button>
                    <button type="button" :class="ui.chip({ offer: true })"><Icon name="eye" />offer: a press adds it</button>
                    <button type="button" :class="ui.chip({ float: true })"><Icon name="eye" />float: over content</button>
                    <button type="button" :class="ui.chip()" disabled><Icon name="filter" />disabled</button>
                    <button type="button" :class="ui.addTile(`px-3 py-1.5`)">ui.addTile</button>
                    <button type="button" :class="ui.overlayChip()"><Icon name="copy" class="text-2xs" />ui.overlayChip</button>
                </div>
                <!-- The chip's sizes, decided once in utilities.css: a call site names one and passes layout only. -->
                <div class="flex flex-wrap items-center gap-3" data-kit="chip-sizes">
                    <button type="button" :class="ui.chip({ size: `sm` })"><Icon name="chevron-up" />size: "sm" · 20px</button>
                    <button type="button" :class="ui.chip()"><Icon name="filter" />md · 26px</button>
                    <button type="button" :class="ui.chip({ size: `lg` })"><Icon name="filter" />size: "lg" · 32px</button>
                    <span :class="ui.chip({ on: true, lead: true })"><Avatar :size="20" name="Ada Lovelace" />lead</span>
                    <span :class="ui.chip({ on: true, trail: true })" class="font-mono">
                        github.com
                        <button type="button" :class="ui.iconButton({ size: `xs`, round: true })" :aria-label="t(`ui.action.remove`)">
                            <Icon name="times" class="text-3xs" />
                        </button>
                    </span>
                </div>
                <!-- A group's heading: the size follows the tier, the tone only when the group IS a state; no count, caption or fill. -->
                <div class="flex flex-wrap items-baseline gap-x-6 gap-y-2">
                    <span class="flex items-baseline gap-2">
                        <SectionHeader label="Connections" />
                        <span class="font-mono text-3xs text-subtle">&lt;SectionHeader&gt;</span>
                    </span>
                    <span class="flex items-baseline gap-2">
                        <SectionHeader label="Your apps" density="dense" />
                        <span class="font-mono text-3xs text-subtle">density="dense"</span>
                    </span>
                    <span class="flex items-baseline gap-2">
                        <SectionHeader label="Failed" tone="danger" />
                        <span class="font-mono text-3xs text-subtle">tone="danger"</span>
                    </span>
                </div>
                <div class="flex flex-wrap items-center gap-3">
                    <PageAction label="Refresh" icon="refresh" hint="Re-read everything" />
                    <PageAction label="Quiet" icon="cog" quiet />
                </div>
                <!-- tabindex isn't needed to see focus — click into any field. -->
                <div class="flex flex-col gap-2">
                    <SectionHeader label="Fields: every variant against every state" density="dense" />
                    <!-- `minmax(0, 1fr)`, not bare `1fr`: a grid item's implicit min-width is auto and won't shrink otherwise. -->
                    <div
                        class="grid max-w-read-lg items-center gap-x-3 gap-y-2 text-2xs text-subtle"
                        style="grid-template-columns: max-content minmax(0, 1fr) minmax(0, 1fr) minmax(0, 1fr)"
                    >
                        <span></span><span>rest</span><span>invalid</span><span>disabled</span>

                        <span class="text-muted">ui.input()</span>
                        <input :class="ui.input(`w-full`)" placeholder="38px, a page or a dialog" />
                        <input :class="[ui.input(`w-full`), `ui-field-error-box`]" placeholder="invalid" />
                        <input :class="ui.input(`w-full`)" placeholder="disabled" disabled />

                        <span class="text-muted">{ size: "sm" }</span>
                        <input :class="ui.input({ size: `sm` }, `w-full`)" placeholder="26px, a dense surface" />
                        <input :class="[ui.input({ size: `sm` }, `w-full`), `ui-field-error-box`]" placeholder="invalid" />
                        <input :class="ui.input({ size: `sm` }, `w-full`)" placeholder="disabled" disabled />

                        <span class="text-muted">{ size: "inline" }</span>
                        <input :class="ui.input({ size: `inline` }, `w-full px-1 text-xs`)" placeholder="stands where text stood" />
                        <input :class="[ui.input({ size: `inline` }, `w-full px-1 text-xs`), `ui-field-error-box`]" placeholder="invalid" />
                        <input :class="ui.input({ size: `inline` }, `w-full px-1 text-xs`)" placeholder="disabled" disabled />

                        <span class="text-muted">field-bare<br />in ui-field-shell</span>
                        <div class="ui-field-shell flex items-center gap-2 px-2.5 py-1.5">
                            <span class="select-none font-mono text-xs text-subtle" aria-hidden="true">$</span>
                            <input class="field-bare min-w-0 flex-1 font-mono md:text-xs" placeholder="the shell takes the focus" />
                        </div>
                        <div class="ui-field-shell ui-field-error-box flex items-center gap-2 px-2.5 py-1.5">
                            <span class="select-none font-mono text-xs text-subtle" aria-hidden="true">$</span>
                            <input class="field-bare min-w-0 flex-1 font-mono md:text-xs" placeholder="invalid" />
                        </div>
                        <div class="ui-field-shell flex items-center gap-2 px-2.5 py-1.5 opacity-50">
                            <span class="select-none font-mono text-xs text-subtle" aria-hidden="true">$</span>
                            <input class="field-bare min-w-0 flex-1 font-mono md:text-xs" placeholder="disabled" disabled />
                        </div>
                    </div>
                    <!-- Inputs sit in an overflow-hidden box: an outward ring would clip and bleed into its neighbor; inset can't. -->
                    <div class="ui-card flex max-w-read-lg gap-1 overflow-hidden p-0">
                        <input :class="ui.input({ size: `sm` }, `min-w-0 flex-1`)" placeholder="clipped container, 4px apart" />
                        <input :class="ui.input({ size: `sm` }, `min-w-0 flex-1`)" placeholder="…and neither ring escapes" />
                    </div>
                </div>
                <div class="grid max-w-read-lg gap-3 md:grid-cols-2">
                    <label class="ui-field">
                        <span class="ui-field-label">Picker</span>
                        <Picker v-model="picked" :options="PICKER_OPTIONS" aria-label="Model" class="w-full" />
                    </label>
                    <div class="flex flex-col gap-1">
                        <span class="ui-field-label">Picker: hinted rows, ghost trigger</span>
                        <div>
                            <Picker v-model="pickedTier" :options="PICKER_HINTED" variant="ghost" aria-label="Access tier" header="Access tier" />
                        </div>
                    </div>
                    <div class="flex flex-col gap-1">
                        <span class="ui-field-label">SearchBar · field, `/` shortcut</span>
                        <SearchBar v-model="query" variant="field" shortcut="/" clearable placeholder="Search settings" />
                    </div>
                    <div class="flex flex-col gap-1">
                        <span class="ui-field-label">SearchBar · dense, switches, busy</span>
                        <SearchBar v-model="denseQuery" v-model:match-case="matchCase" variant="field" dense clearable busy placeholder="Search in files…" />
                    </div>
                    <div class="flex flex-col gap-1">
                        <span class="ui-field-label">SearchBar · panel band</span>
                        <div class="overflow-hidden rounded-lg border border-line bg-canvas">
                            <SearchBar v-model="bandQuery" clearable placeholder="Search models…" />
                            <p class="px-3 py-2 text-2xs text-subtle">The popover's first row: its frame is the popover's.</p>
                        </div>
                    </div>
                    <div class="flex flex-col gap-1">
                        <span class="ui-field-label">FilterBar · controls</span>
                        <FilterBar v-model="filter" placeholder="Filter…">
                            <template #controls>
                                <Picker v-model="pickedTier" :options="PICKER_HINTED" variant="ghost" aria-label="Access tier" />
                            </template>
                        </FilterBar>
                    </div>
                    <!-- What the options ARE picks the variant: a filter is pills; the parts of a page are tabs, and in a bar, xs ones whose line is its foot. -->
                    <div class="flex flex-col gap-2">
                        <span class="ui-field-label">SegmentedControl · pills: a view, filter or short value · underline: a page's parts · a plain number is how many, a plate is what waits on you</span>
                        <SegmentedControl v-model="segment" :options="SEGMENTS" />
                        <SegmentedControl v-model="part" variant="underline" :options="PARTS" />
                        <SegmentedControl v-model="part" size="xs" variant="underline" class="min-h-8 rounded-t-md bg-card px-3" :options="PARTS" />
                        <span class="ui-field-label">ChoiceRows · the answer a card or dialog is about, each with its line of meaning (on a settings page: pills in a row)</span>
                        <ChoiceRows v-model="posture" :options="POSTURES" label="What its agents may do" />
                    </div>
                    <div class="flex flex-col gap-1">
                        <span class="ui-field-label">ui.emptyState</span>
                        <div :class="ui.emptyState()">Nothing here yet.</div>
                    </div>
                    <div class="flex flex-col gap-1">
                        <span class="ui-field-label">InlineRename · title, row, read-only, refusing</span>
                        <!-- Typography is the caller's and the field takes it: the same component reads as a heading here and as a row's name below it. -->
                        <div class="flex flex-col gap-2">
                            <InlineRename
                                :value="renamed"
                                :write="saveRename"
                                label="Sandbox name"
                                action="Rename sandbox"
                                class="text-lg font-semibold"
                            />
                            <InlineRename :value="renamed" :write="saveRename" label="Sandbox name" action="Rename sandbox" class="text-sm" />
                            <InlineRename :value="undefined" :write="saveRename" label="Sandbox name" fallback="Unnamed" class="text-sm" />
                            <InlineRename
                                :value="renamedRefused"
                                :write="refuseRename"
                                label="Account name"
                                class="text-sm"
                                failure="Couldn't rename that account."
                            />
                            <InlineRename :value="renamed" :write="saveRename" label="Sandbox name" :editable="false" class="text-sm" />
                        </div>
                    </div>
                </div>
                <div class="grid max-w-read-lg gap-3 md:grid-cols-2">
                    <div class="flex flex-col gap-1">
                        <span class="ui-field-label">ProseField</span>
                        <ProseField v-model="prose" placeholder="Write something…" />
                    </div>
                    <div class="flex flex-col gap-1">
                        <span class="ui-field-label">CodeField</span>
                        <CodeField v-model="source" lang="typescript" :aria-label="t(`a11yKit.codeField`)" />
                    </div>
                </div>
                <div class="max-w-read-lg">
                    <span class="ui-field-label">Code</span>
                    <Code :code="source" lang="typescript" />
                </div>
                <!-- Not a code field or a prose field: a markdown document is neither source nor a plain paragraph. -->
                <!-- The two frames, side by side, because the wrong one is the mistake this component keeps inviting:
                     a document dropped into a field shell inside a card is a hole punched in the section. -->
                <div class="grid max-w-read-lg gap-6 md:grid-cols-2">
                    <div class="flex flex-col gap-1">
                        <span class="ui-field-label">MarkdownDocument · frame="none"</span>
                        <div class="ui-field-shell p-3">
                            <MarkdownDocument v-model="note" editable :stored="noteOnDisk" save="auto" label="A note" @save="noteOnDisk = $event">
                                <template #note>Written as you type, like the file it is.</template>
                            </MarkdownDocument>
                        </div>
                    </div>
                    <RowGroup label="MarkdownDocument · frame=&quot;section&quot;">
                        <MarkdownDocument
                            v-model="policy"
                            frame="section"
                            editable
                            :stored="policyOnDisk"
                            save="explicit"
                            label="A policy"
                            @save="policyOnDisk = $event"
                        >
                            <template #note>Every turn reads this, so it waits to be told.</template>
                        </MarkdownDocument>
                    </RowGroup>
                </div>
            </section>

            <section class="flex flex-col gap-4">
                <SectionHeader label="Overlays" :heading="2" />
                <p class="text-xs text-muted">
                    Every one of these measures its room against the window its anchor is in, which is what makes them right inside a floating panel.
                </p>
                <div class="flex flex-wrap items-center gap-3">
                    <SegmentedControl v-model="modalSize" :options="MODAL_SIZES.map((value) => ({ label: value, value }))" size="sm" />
                    <Button tier="boring" size="small" label="Open modal" @click="modalOpen = true" />
                    <Button tier="quiet" size="small" tone="danger" label="Open confirm" @click="confirmOpen = true" />
                    <button ref="anchoredTrigger" type="button" :class="ui.addTile(`px-3 py-1.5`)" @click="anchoredOpen = !anchoredOpen">
                        Anchored overlay
                    </button>
                    <button ref="coachTrigger" type="button" :class="ui.addTile(`relative px-3 py-1.5`)" @click="coachOpen = !coachOpen">
                        Coach mark<Beacon size="sm" class="absolute -right-1 -top-1" />
                    </button>
                    <button ref="responsiveTrigger" type="button" :class="ui.addTile(`px-3 py-1.5`)" @click="responsiveOpen = !responsiveOpen">
                        Responsive overlay
                    </button>
                    <Button tier="boring" size="small" label="Open resources" @click="resourcesOpen = true" />
                </div>
            </section>
        </div>

        <Modal v-model:open="modalOpen" :size="modalSize" header="A modal">
            <template #description>
                Size <b>{{ modalSize }}</b
                >. Narrow the window past it and the clamp takes over; shorten it and the body scrolls under rules that appear at its edges.
            </template>
            <div class="flex flex-col gap-4">
                <label class="ui-field">
                    <span class="ui-field-label">Name</span>
                    <input :class="ui.input(`w-full`)" placeholder="A field, cut into the dialog's ground" />
                </label>
                <!-- The same <RowGroup> a page draws as a card: on a dialog it is its rows and their hairlines, with no box. -->
                <RowGroup label="A group on a dialog">
                    <Row icon="bolt" title="No card in a card" description="The dialog is the card, so the group draws no surface of its own." />
                    <Row icon="align-left" title="Rows line up with the words" description="Their text starts where the title and the field do." />
                </RowGroup>
                <p v-for="line in 10" :key="line">Body line {{ line }}, so the scroll cap has something to cap.</p>
            </div>
            <template #footer>
                <Button label="Cancel" tier="quiet" @click="modalOpen = false" />
                <Button tier="accent" label="Save" @click="modalOpen = false" />
            </template>
        </Modal>

        <ConfirmDialog
            :open="confirmOpen"
            header="Delete these files?"
            description="They leave the workspace and its history. This can't be undone."
            header-icon="trash"
            confirm-label="Delete"
            confirm-icon="trash"
            :items="[`src/lib/checkout.ts`, `src/pricing/CheckoutPanel.tsx`, `tests/checkout.spec.ts`]"
            @cancel="confirmOpen = false"
            @confirm="confirmOpen = false"
        >
            <template #item="{ item }"><span class="truncate font-mono text-xs">{{ item }}</span></template>
        </ConfirmDialog>

        <!-- Same fixture the Share line above reads from, so the two views can't drift apart. -->
        <SandboxResourcesDialog
            :open="resourcesOpen"
            name="work"
            :current="KIT_SANDBOXES[0]?.resources"
            :engine="{ memoryBytes: 32 * 1024 ** 3, cpus: 8 }"
            @cancel="resourcesOpen = false"
            @apply="resourcesOpen = false"
        />

        <AnchoredOverlay v-model="anchoredOpen" :anchor="anchoredTrigger ?? undefined" side="bottom" cross="start">
            <div class="flex w-64 flex-col gap-1 p-2">
                <p class="text-xs text-content">Hangs off its trigger, flips when there is no room, clamps into the viewport.</p>
            </div>
        </AnchoredOverlay>

        <CoachMark v-model="coachOpen" :anchor="coachTrigger ?? undefined" eyebrow="Step 2 of 4" title="Start your first agent" action="Write a task">
            Points at the one press that finishes the step. Nothing dims behind it, and a press anywhere else closes it.
        </CoachMark>

        <ResponsiveOverlay
            v-model="responsiveOpen"
            :anchor="responsiveTrigger ?? undefined"
            header="Responsive overlay"
            side="bottom"
            cross="start"
            panel-class="w-64"
            padded
            titled
        >
            <p class="text-xs text-content">The same panel on a desktop; a thumb-reachable sheet on a phone. One open flag.</p>
        </ResponsiveOverlay>
    </Page>
</template>
