// Dev-only copy exercises the slots in the site kit. The live figures and the feature card use production content.
import { automateCard } from "../figures/automate-flow";
import type { FlowNode, TipContent } from "./kit";

export const kitPage = {
    eyebrow: "Dev only",
    heading: "Site design kit",
    lede: "Compare the site with the editor, then switch your system theme to check the other look.",
    tip: {
        title: "Preview only",
        body: "Only the development server renders this page.",
    } satisfies TipContent,
    sample: "Sample copy",
};

export const sections = {
    automations: { eyebrow: "Automations", heading: "From a trigger to a session" },
    access: { eyebrow: "Access map", heading: "Who can reach each resource?" },
    tokens: {
        eyebrow: "Tokens",
        heading: "What every component reads.",
        lede: "Type, inks, metals, series, materials, grounds, rhythm and motion, from system.css and global.css.",
    },
    budgets: {
        eyebrow: "Words",
        heading: "The copy budgets, as code.",
        lede: "Copy that exceeds a slot’s word limit in COPY_BUDGETS fails the render.",
    },
    glyphs: {
        eyebrow: "Glyph",
        heading: "The registry, in both renderings.",
        lede: "Use a line icon for product UI and reserve gilt for featured artwork.",
    },
    drawings: {
        eyebrow: "Drawings",
        heading: "Every drawing that is not the editor's.",
        lede: "Each has a reason. Review a new one against these before adding it.",
    },
    tips: { eyebrow: "Tip", heading: "Detail on demand.", lede: "Hover, focus or tap a term, a tile or an info button." },
    heads: { eyebrow: "SectionHead", heading: "Heads, start and centre.", lede: "Eyebrow, display-2 heading, one sentence, the (i), one action." },
    grounds: {
        eyebrow: "Band",
        heading: "The four grounds a band may choose.",
        lede: "The plate stays with a page's first screen and the closing band.",
    },
    tiles: {
        eyebrow: "FeatureTile",
        heading: "Tiles in a grid of two, three or four.",
        lede: "Each tile has a glyph, a title, one line and optional detail.",
    },
    stats: { eyebrow: "Stat", heading: "Numbers that arrive.", lede: "The HTML holds the final value before the count starts on screen." },
    flows: { eyebrow: "Flow", heading: "Work moving from step to step.", lede: "A pulse follows the path between steps and pauses off screen." },
};

const sampleTip: TipContent = {
    title: "How it works",
    body: "An agent runs in its own sandbox with its own branch, and nothing lands on main until you have read the diff and approved it.",
    rows: [
        { label: "Sandbox", value: "Your machine" },
        { label: "Branch", value: "agent/fix-ci" },
    ],
    link: { label: "Read the docs", href: "/docs/" },
};

export const tipSamples = {
    sentence: "A sandbox is a machine your agents work on",
    term: {
        term: "sandbox",
        tip: {
            title: "A sandbox",
            body: "A machine you own, or one we host, where agents run with only the access you grant them.",
        } satisfies TipContent,
    },
    info: sampleTip,
    short: { title: "Plain", body: "A Tip with a title and a body, nothing else." } satisfies TipContent,
};

export const headSamples = {
    start: {
        eyebrow: "Automate",
        heading: "Start an agent from an event.",
        lede: "A push, an alert or a schedule wakes a fresh session that works on its own branch.",
        terms: { "fresh session": { title: "A fresh session", body: "A new agent with an empty context, its own transcript and its own checkout." } },
        tip: sampleTip,
        action: { label: "See automations", href: "/features/automate/" },
    },
    centre: {
        eyebrow: "Pricing",
        heading: "Free on your own machine, forever.",
        lede: "Pay only for the models you choose, at their own prices.",
        action: { label: "Download the app", href: "/download/", kind: "primary" as const },
    },
};

export const groundSamples = {
    wall: { eyebrow: "Wall", heading: "A light grid behind a short section.", lede: "An 84px gold hairline grid fading from the top." },
    lamp: {
        eyebrow: "Lamp",
        heading: "A band whose exhibit is the point.",
        lede: "A warm pool of light behind the exhibit, never two bands running.",
    },
    plinth: { label: "A strip on the plinth" },
    plain: { eyebrow: "Plain", heading: "Text-dense bands stand on the canvas.", lede: "An FAQ, a ledger, a legal page." },
};

export const tileSamples = [
    {
        glyph: "agents",
        title: "Agent workspace",
        line: "Many agents on one board, each in its own sandbox.",
        tip: { title: "One board", body: "Every agent's card shows its model, branch, cost and diff, and opens on its transcript." },
        href: "/features/run/",
        action: "Open the board",
    },
    {
        glyph: "integrations",
        title: "Integrations",
        line: "Wire in outside systems with keys that stay yours.",
        tip: {
            title: "Your keys",
            body: "Credentials are stored in your sandbox, and an agent reaches a system only through the access you grant.",
            link: { label: "Read about access", href: "/docs/" },
        },
        href: "/features/connect/",
        action: "See integrations",
    },
    {
        glyph: "approvals",
        title: "Approvals",
        line: "Nothing lands until you have read the diff.",
        tip: { title: "The diff first", body: "An agent's change waits on its card with its tests until you approve, ask again or throw it away." },
        href: "/features/review/",
        action: "See approvals",
    },
    {
        glyph: "self-hosting",
        title: "Self-hosting",
        line: "Run the whole workspace on a machine you own.",
    },
] as const;

export const statSamples = {
    meter: {
        value: 5869,
        of: 6120,
        label: "commits by agents",
        tip: {
            title: "Counted at build",
            body: "Read from git when the page is built, never typed by hand.",
            rows: [{ label: "Since", value: "2026-07-12" }],
        } satisfies TipContent,
    },
    prefix: { value: 20, prefix: "$", label: "a month, hosted" },
    suffix: { value: 99.9, suffix: "%", label: "uptime last quarter" },
    word: { word: "MIT", label: "the whole engine" },
    glyph: { value: 42, label: "extensions in the registry", glyph: "extensions" as const },
};

const flowTips: TipContent[] = [
    { title: "What wakes it", body: "A push, an alert, a payment, an email, a message or a schedule." },
    { title: "Your command", body: "The optional check reads the event first. Exit 0 starts a session and any other exit skips the run." },
    { title: "The run", body: "It opens on your board with its own transcript, branch and checkout." },
];

export const flowSamples = {
    caption: automateCard.caption,
    nodes: automateCard.nodes.map((node, index) => ({ ...node, tip: flowTips[index] })),
};

export const longFlowSample = {
    caption: "Five steps from a request to a merged change.",
    nodes: [
        { glyph: "community", title: "You ask", label: "chat" },
        { glyph: "sandbox", title: "A sandbox starts", label: "your machine" },
        { glyph: "agents", title: "An agent works", label: "agent/fix-ci" },
        { glyph: "approvals", title: "You approve", label: "the diff" },
        { glyph: "branch", title: "It lands", label: "main" },
    ] satisfies FlowNode[],
};

/** The drawings the site still makes itself (DESIGN.md, "Icons" and "Figures and diagrams"): where each lives and why
    the editor's parts do not draw it. Everything else is the editor's glyphs, FigureNode, FigureGroup, FigureBox,
    FigureWire, Flow and the access map. */
export const specialDrawings: readonly { name: string; where: string; why: string; files: readonly string[] }[] = [
    {
        name: "The temple",
        where: "TempleFigure, the home page's hero",
        why: "The entrance and the analogy that teaches the model. Its claims use the editor's glyphs.",
        files: ["components/figures/TempleFigure.astro"],
    },
    {
        name: "The worksite",
        where: "WorksiteFigure",
        why: "An analogy where place matters, kept with the temple.",
        files: ["components/figures/WorksiteFigure.astro"],
    },
    {
        name: "The shared agent",
        where: "SharedAgentEmblem, the headline",
        why: "Brand art at the headline's cap height, not a product subject.",
        files: ["components/landing/SharedAgentEmblem.astro"],
    },
    {
        name: "Lotus, lozenge, corners",
        where: "ornaments.ts",
        why: "The brand's mark, a list row's mark, and the frame of a page's one featured exhibit.",
        files: ["components/ornaments.ts"],
    },
    {
        name: "Gilt menu glyphs",
        where: "navIcons.ts, through NavNiche and Glyph",
        why: "The menu's layered rendering of the app's own lines, at twice the rail's size.",
        files: ["lib/navIcons.ts", "components/kit/Glyph.astro"],
    },
    {
        name: "Role marks",
        where: "RoleMark, on the access map and Sandboxing",
        why: "The app's own drawing of a role (RoleMark.vue), rendered for static HTML.",
        files: ["components/figures/RoleMark.astro"],
    },
    {
        name: "Brand marks",
        where: "PROVIDER_BRAND_PATHS, desktop-downloads.ts, download/glyphs.ts, CreatorLinks, the hero's system marks",
        why: "Owners' marks, kept intact. Each names a provider or a system.",
        files: ["components/ProviderMark.astro", "components/download/glyphs.ts", "components/CreatorLinks.astro", "components/Landing.astro"],
    },
    { name: "Charts", where: "benchmarks, ResultPoster", why: "Drawn from measured values, units and series, in HTML.", files: [] },
    {
        name: "Bent lines",
        where: "AccessMapFigure, SameSandbox",
        why: "Connectors that bend between HTML cards, in the figure grammar's SVG parts. FigureWire only runs straight.",
        files: ["components/download/SameSandbox.astro"],
    },
    {
        name: "Chrome strokes",
        where: "Nav and MobileNav chevrons and arrows, DownloadCta, /about/'s quote mark",
        why: "Single strokes tied to their own control's motion. No subject to name.",
        files: ["components/Nav.astro", "components/MobileNav.astro", "components/DownloadCta.astro", "pages/about.astro"],
    },
];

/** Every file that draws shapes of its own. `diagram-glyphs.test.ts` fails on a drawing missing from this list, and
    `figure-grammar.test.ts` lets these, and only these, keep shapes, line weights and choreography of their own; their
    colour and type still come from the roles. */
export const specialDrawingFiles: readonly string[] = specialDrawings.flatMap((drawing) => drawing.files);
