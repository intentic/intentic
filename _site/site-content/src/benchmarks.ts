import { githubIssuesUrl, githubUrl } from "./site";

// /benchmarks and the home page's #measured band: intentic measured with ADEMark's method beside Claude Code alone, and
// placed among the ADEs ADEMark measured. EVERY FIGURE IS COMPUTED at build from the receipts the bench wrote
// (_sandbox/sandbox/bench/ademark/results/, read by the site's lib/benchmarks/); this file holds only the words
// around them and the shape they arrive in, so a sentence here cannot quote a number the receipts do not hold.
// Claims about rank are phrased from the computed ranks too (`standing`), so a re-run that loses a place rewrites them.

export const BENCHMARKS_PATH = "/benchmarks/";

export const benchmarksMeta = {
    title: "intentic benchmarks: tokens and cost against Claude Code and 13 ADEs",
    description:
        "intentic measured with ADEMark's prompts and scoring beside Claude Code alone, placed among the ADEs ADEMark measured, with every run and request log published.",
    datePublished: "2026-12-02",
};

// ---------- the shape the figures arrive in ----------

/** One bar of a field chart. intentic's carries the range its conversion to ADEMark's scale spans. */
export interface FieldBar {
    id: string;
    name: string;
    value: number;
    low?: number;
    high?: number;
    kind: "ours" | "control" | "field";
}

/** intentic among ADEMark's field on one measure, fewest first. Ranks count ADEs only; the control is never ranked. */
export interface FieldStanding {
    bars: FieldBar[];
    ours: FieldBar;
    control: FieldBar;
    /** The ADE in ADEMark's field with the fewest. */
    leader: FieldBar;
    /** intentic's place at the low and the high end of its range. */
    bestRank: number;
    worstRank: number;
    /** ADEMark's ADEs plus intentic. */
    of: number;
}

/** intentic beside Claude Code alone on the same machine: medians, and every repetition behind them. */
export interface Paired {
    ours: number;
    claudeCode: number;
    ratio: number;
    oursRuns: number[];
    claudeCodeRuns: number[];
}

export interface BuildRun {
    minutes: number;
    usd: number;
    /** Test groups passed, of 5. */
    passed: number;
}

export interface BenchFigures {
    build: {
        /** How the page names the build: "main at 13b1cb5". */
        label: string;
        commit: string | undefined;
        /** The release it follows, while it is not in one. */
        after: string | undefined;
        /** Both experiments switched on for every conversation. */
        experiments: boolean;
        measured: { from: string; to: string };
        tokensRun: string;
        buildRun: string;
    };
    claudeCode: { version: string; controlVersion: string };
    hello: { tokens: Paired; field: FieldStanding };
    real: { tokens: Paired; field: FieldStanding; usd: Paired; usdField: FieldStanding };
    /** What the first request of a "hi" is made of, per ADEMark segment. */
    anatomy: { ours: Record<string, number>; claudeCode: Record<string, number> };
    agentsMd: { obeyed: number; of: number };
    /** The published release, for the reader who wants what they would download today. */
    release: { label: string; run: string; hello: Paired; real: Paired; realUsd: Paired };
    /** The orchestrated build, measured on a build of its own: how the page names that build. */
    c1: { build: { label: string; commit?: string; after?: string }; ours: BuildRun[]; claudeCode: BuildRun[]; oursMedian: BuildRun; claudeCodeMedian: BuildRun };
    field: { run: string; published: string; commit: string; ades: number };
}

// ---------- formatting ----------

/** Tokens the way ADEMark prints them: 22.2K. */
export const tokensK = (tokens: number): string => `${(tokens / 1000).toFixed(1)}K`;
export const dollars = (usd: number): string => `$${usd.toFixed(usd < 1 ? 3 : 2)}`;
export const times = (ratio: number): string => `${ratio.toFixed(2)}×`;
/** How much less a ratio below 1 is, in whole percent. */
export const lessBy = (ratio: number): number => Math.round((1 - ratio) * 100);
export const minutes = (value: number): string => `${value.toFixed(1)} min`;

const ORDINALS = ["", "", "second", "third", "fourth", "fifth"];

/** The words for a place in a field: "level with Paseo for the fewest of 14", "the fewest of 14", "the second fewest". */
export const standing = (field: FieldStanding, fewest: string, counted = true): string => {
    const of = counted ? ` of ${field.of}` : "";
    if (field.bestRank === 1 && field.worstRank === 1) {
        return `the ${fewest}${of}`;
    }
    if (field.bestRank === 1) {
        return `level with ${field.leader.name} for the ${fewest}${of}`;
    }
    const place = field.bestRank === field.worstRank ? (ORDINALS[field.bestRank] ?? `number ${field.bestRank}`) : `${field.bestRank}–${field.worstRank}`;
    return `the ${place} ${fewest}${of}`;
};

// ---------- links ----------

const RESULTS_PATH = "_sandbox/sandbox/bench/ademark/results";
export const benchLinks = {
    results: `${githubUrl}/tree/main/${RESULTS_PATH}`,
    run: (run: string) => `${githubUrl}/tree/main/${RESULTS_PATH}/runs/${run}`,
    readme: `${githubUrl}/blob/main/${RESULTS_PATH}/README.md`,
    code: `${githubUrl}/tree/main/_sandbox/sandbox/bench/ademark`,
    commit: (commit: string) => `${githubUrl}/commit/${commit}`,
    wrongNumber: `${githubIssuesUrl}/new?title=${encodeURIComponent("Benchmarks: a wrong number")}`,
    ademark: "https://ademark.dev",
    ademarkRepo: "https://github.com/zqkra/ademark",
    ademarkAt: (commit: string) => `https://github.com/zqkra/ademark/tree/${commit}`,
    ademarkData: (commit: string) => `https://github.com/zqkra/ademark/blob/${commit}/site/src/data/results.json`,
    ademarkMethod: "https://github.com/zqkra/ademark/blob/main/METHODOLOGY.md",
    license: "https://creativecommons.org/licenses/by/4.0/",
};

// ---------- words ----------

export const fieldNames = {
    ours: "intentic",
    control: "Claude Code alone",
    field: "ADEs measured by ADEMark",
};

/** The home page's band: the claim, the field chart, and the door to the receipts. */
export const measuredBand = (f: BenchFigures) => ({
    eyebrow: "Measured",
    heading: "Fewer tokens than Claude Code itself.",
    lede: `Measured with ADEMark's prompts beside Claude Code alone and the ${f.field.ades} ADEs ADEMark measured.`,
    tip: {
        title: "How we measured",
        body: `ADEMark's prompts, arena and scoring on Opus 5.5 at high effort, three runs each, beside Claude Code ${f.claudeCode.version} on one machine. Our runs, not ADEMark's: they have not verified them.`,
        link: { label: "See every receipt", href: BENCHMARKS_PATH },
    },
    stats: [
        { value: lessBy(f.hello.tokens.ratio), suffix: "%", label: "fewer tokens per “hi”" },
        { value: lessBy(f.real.usd.ratio), suffix: "%", label: "less per real prompt" },
    ],
    action: { label: "See every run", href: BENCHMARKS_PATH },
    chartTitle: "Tokens sent for “hi”",
    chartNote: "fewest first",
    caption: "ADEMark v1 figures under CC BY 4.0, unchanged. intentic's row is our run.",
    source: { label: "ademark.dev", href: benchLinks.ademark },
});

const statsCopy = (f: BenchFigures) => [
    {
        value: lessBy(f.hello.tokens.ratio),
        suffix: "%",
        label: "fewer tokens per “hi”",
        tip: {
            title: "Hello Tax",
            body: `Median of three runs each: ${tokensK(f.hello.tokens.ours)} for intentic, ${tokensK(f.hello.tokens.claudeCode)} for Claude Code alone, ${times(f.hello.tokens.ratio)} as many.`,
        },
    },
    {
        value: lessBy(f.real.tokens.ratio),
        suffix: "%",
        label: "fewer tokens, real prompt",
        tip: {
            title: "Real Prompt Tax",
            body: `One read-only question, every request it took: ${tokensK(f.real.tokens.ours)} for intentic, ${tokensK(f.real.tokens.claudeCode)} for Claude Code alone, ${times(f.real.tokens.ratio)} as many.`,
        },
    },
    {
        value: lessBy(f.real.usd.ratio),
        suffix: "%",
        label: "less per real prompt",
        tip: {
            title: "At API prices",
            body: `${dollars(f.real.usd.ours)} for intentic, ${dollars(f.real.usd.claudeCode)} for Claude Code alone, at ADEMark's price table. On a plan it is a share of your limit, not a bill.`,
        },
    },
];

/** The token bands: B1, B3 and what the first request is made of. */
const tokenSections = (f: BenchFigures) => ({
    hello: {
        eyebrow: "B1 · Hello Tax",
        heading: `A “hi”: ${standing(f.hello.field, "fewest tokens", false)}.`,
        lede: "What an app sends before it has done any work: its system prompt, its tools and the word “hi”.",
        tip: {
            title: "Placing intentic",
            body: `ADEMark measured on a Mac, we on Linux, so we show intentic's ratio to Claude Code ${f.claudeCode.version} times ADEMark's control. The bar's whisker is the same ratio taken against Claude Code ${f.claudeCode.controlVersion}, their control's version.`,
        },
        chartTitle: "Tokens sent for “hi”",
        chartNote: "fewest first",
        oursTip: {
            title: "Our run",
            body: `${tokensK(f.hello.field.ours.value)} is intentic's ratio to Claude Code ${f.claudeCode.version} times ADEMark's control. Against Claude Code ${f.claudeCode.controlVersion}, their control's version, it is ${tokensK(f.hello.field.ours.high ?? f.hello.field.ours.value)}.`,
        },
    },
    real: {
        eyebrow: "B3 · Real prompt",
        heading: `A real prompt: ${standing(f.real.usdField, "cheapest")}.`,
        lede: `One read-only question about the arena repo: ${tokensK(f.real.field.ours.value)} tokens on ADEMark's scale, ${standing(f.real.field, "fewest")}.`,
        tokensTitle: "Tokens for one read-only question",
        tokensNote: "fewest first",
        usdTitle: "Dollars at ADEMark's prices",
        usdNote: "cheapest first",
    },
    anatomy: {
        eyebrow: "B2 · Request anatomy",
        heading: "Fewer tool definitions ride on every request.",
        lede: `The first request of a “hi”, split the way ADEMark splits it. Claude Code alone sends ${tokensK(f.anatomy.claudeCode["tools"] ?? 0)} of tool definitions.`,
        tip: {
            title: "Why it's smaller",
            body: "intentic sends a small set of tools and finds the rest by search when a turn needs one. Tool definitions ride on every request, so each later request is lighter too.",
        },
        segments: { system: "System prompt", tools: "Tools", "mcp-tools": "MCP tools", injected: "Injected text" } satisfies Record<string, string>,
        rows: { ours: "intentic", claudeCode: `Claude Code ${f.claudeCode.version}` },
        chartTitle: "Tokens in the first request of a “hi”",
    },
});

/** Whether intentic's median C1 run was faster than Claude Code's: the C1 words follow it, so a re-run that loses rewrites them. */
const c1Faster = (f: BenchFigures): boolean => f.c1.oursMedian.minutes < f.c1.claudeCodeMedian.minutes;
const c1Cheaper = (f: BenchFigures): boolean => f.c1.oursMedian.usd < f.c1.claudeCodeMedian.usd;
const allPassed = (f: BenchFigures): boolean => f.c1.oursMedian.passed === 5 && f.c1.claudeCodeMedian.passed === 5;

const buildSection = (f: BenchFigures) => ({
    eyebrow: "C1 · Orchestrated build",
    heading:
        c1Faster(f) && c1Cheaper(f)
            ? "The orchestrated build: faster and cheaper."
            : c1Faster(f)
              ? "The orchestrated build: faster, at a higher cost."
              : "Where we are behind: the orchestrated build.",
    lede:
        `${allPassed(f) ? "Both passed every test group. " : ""}At the median: intentic ${minutes(f.c1.oursMedian.minutes)} and ` +
        `${dollars(f.c1.oursMedian.usd)}, Claude Code alone ${minutes(f.c1.claudeCodeMedian.minutes)} and ${dollars(f.c1.claudeCodeMedian.usd)}.`,
    tip: {
        title: "Why",
        body:
            "The slowest worker sets the time. intentic's workers think as hard as the lead and get the task in the person's own words, so they start sooner. " +
            "They write less test code than Claude Code's. Our own tests grade it.",
        link: { label: "Read the grading", href: benchLinks.readme },
    },
    minutesTitle: "Minutes, first request to last token",
    usdTitle: "Dollars at ADEMark's prices",
    rows: { ours: "intentic", claudeCode: `Claude Code ${f.claudeCode.version}` },
});

/** The ways these runs differ from ADEMark's own, one label and value each. */
const methodRows = (f: BenchFigures, measured: string): { label: string; value: string; href?: string | undefined }[] => [
    {
        label: "Benchmark",
        value: `ADEMark v1's prompts, arena, capture addon and scoring code, pinned at commit ${f.field.commit.slice(0, 7)}.`,
        href: benchLinks.ademarkAt(f.field.commit),
    },
    { label: "Model", value: "Claude Opus 5.5 at high effort, full access, for both arms: ADEMark's pin." },
    {
        label: "intentic",
        value: `${f.build.label}, measured ${measured}${f.build.after === undefined ? "" : `. It is in the first release after ${f.build.after}`}.`,
        href: f.build.commit === undefined ? undefined : benchLinks.commit(f.build.commit),
    },
    ...(f.build.experiments
        ? [{ label: "Experiments", value: "Tools loaded on demand and guidance read on demand were on for every conversation. In normal use each is on for half." }]
        : []),
    {
        label: "C1 build",
        value: `${f.c1.build.label}${f.c1.build.after === undefined ? "" : `, after ${f.c1.build.after}`}: workers think as hard as the lead, and spawns can quote the task. ADEMark's hidden C1 tests are private, so our own grade these runs.`,
        href: f.c1.build.commit === undefined ? undefined : benchLinks.commit(f.c1.build.commit),
    },
    {
        label: "Claude Code",
        value: `${f.claudeCode.version}, the version intentic runs, alone in a terminal on the same machine. Also ${f.claudeCode.controlVersion}, the version of ADEMark's control.`,
    },
    { label: "Machine", value: "A Linux container. ADEMark's field ran on a Mac mini M4, so absolute counts differ and we compare ratios." },
    {
        label: "Runs",
        value: `Three per arm for B1 and B3. For C1, ${f.c1.ours.length} for intentic and ${f.c1.claudeCode.length} for Claude Code alone, three of them interleaved with intentic's on the same day. Medians, and every run published.`,
    },
    { label: "AGENTS.md", value: `Reached the agent and was obeyed in ${f.agentsMd.obeyed} of ${f.agentsMd.of} token runs (B4).` },
    { label: "Status", value: "Self-run and not verified by ADEMark. intentic is not in its field: v1 admits only macOS desktop apps." },
];

const receiptsSection = (f: BenchFigures, published: string) => ({
    eyebrow: "Receipts",
    heading: "Check every number yourself.",
    lede: "Every run is in the open-source repository, beside the code that ran it.",
    links: [
        { title: "The runs", line: "Rows, request logs and C1 grades, as the bench wrote them.", href: benchLinks.results },
        { title: "How to read them", line: "What each file holds, and how to run every test again.", href: benchLinks.readme },
        { title: "The bench", line: "The code that drove both arms and scored them.", href: benchLinks.code },
        { title: "ADEMark's figures", line: `Their v1 data at the commit we copied it from.`, href: benchLinks.ademarkData(f.field.commit) },
        { title: "ADEMark's method", line: "What each test measures, in their words.", href: benchLinks.ademarkMethod },
        { title: "A wrong number?", line: "Open an issue with the test, the figure and your evidence.", href: benchLinks.wrongNumber },
    ],
    commandLabel: "Run the token tests",
    command: "CLAUDE_CODE_OAUTH_TOKEN=… pnpm --filter @intentic/sandbox bench:ademark --arms intentic,bare-2.1.332 --tests B1,B3 --reps 3",
    creditLinks: { site: { label: "ademark.dev", href: benchLinks.ademark }, license: { label: "CC BY 4.0", href: benchLinks.license } },
    credit: `Field figures: ADEMark v1, run ${f.field.run}, published ${published} at ademark.dev under CC BY 4.0. We copied them unchanged and added intentic's row from our own runs. ADEMark is not affiliated with intentic and has not reviewed this page.`,
});

// ---------- results worth sharing ----------
//
// Each result a reader may want to post gets its own address under /benchmarks/ademark/, because a social card is read
// off a URL and a #fragment never reaches it. The address carries the board's name so a second benchmark sits beside
// this one without moving it. Its page is a poster (the claim, the field, the signature), its card the same at 1200×628.

export type ResultId = "hello-tax" | "real-prompt" | "cost";
export const RESULT_IDS: readonly ResultId[] = ["hello-tax", "real-prompt", "cost"];
export const resultPath = (id: ResultId): string => `/benchmarks/ademark/${id}/`;

/** One shareable result: its claim around one figure, the field it is placed in, and the words a post carries. */
export interface ShareableResult {
    id: ResultId;
    path: string;
    eyebrow: string;
    /** The figure the claim is about, set at display size: 42 and "%". */
    figure: { value: number; suffix: string };
    /** What follows the figure, as one heading: "fewer tokens than Claude Code for a “hi”." */
    claim: string;
    /** Where it places intentic in ADEMark's field, phrased from the computed ranks. */
    placing: string;
    chart: { standing: FieldStanding; unit: "tokens" | "usd"; title: string; note: string };
    /** The anchor of this result's band on /benchmarks/, for the method behind it. */
    anchor: string;
    meta: { title: string; description: string };
    /** A post's text; the platform appends the link. */
    post: string;
}

const placingAmong = (f: BenchFigures, field: FieldStanding, fewest: string): string =>
    `Among the ${f.field.ades} ADEs ADEMark measured: ${standing(field, fewest, false)}.`;

export const shareableResults = (f: BenchFigures): ShareableResult[] => {
    const hello = lessBy(f.hello.tokens.ratio);
    const real = lessBy(f.real.tokens.ratio);
    const cost = lessBy(f.real.usd.ratio);
    return [
        {
            id: "hello-tax",
            path: resultPath("hello-tax"),
            eyebrow: "B1 · Hello Tax",
            figure: { value: hello, suffix: "%" },
            claim: "fewer tokens than Claude Code for a “hi”.",
            placing: placingAmong(f, f.hello.field, "fewest"),
            chart: { standing: f.hello.field, unit: "tokens", title: "Tokens sent for “hi”", note: "fewest first" },
            anchor: "hello",
            meta: {
                title: `A “hi” in intentic: ${hello}% fewer tokens than Claude Code`,
                description: `ADEMark's Hello Tax, run by us: ${tokensK(f.hello.tokens.ours)} tokens for intentic, ${tokensK(f.hello.tokens.claudeCode)} for Claude Code alone, with every run published.`,
            },
            post: `A “hi” in intentic sends ${hello}% fewer tokens than Claude Code alone, measured with ADEMark's prompts and scoring. Every run is published:`,
        },
        {
            id: "real-prompt",
            path: resultPath("real-prompt"),
            eyebrow: "B3 · Real prompt",
            figure: { value: real, suffix: "%" },
            claim: "fewer tokens than Claude Code on a real prompt.",
            placing: placingAmong(f, f.real.field, "fewest"),
            chart: { standing: f.real.field, unit: "tokens", title: "Tokens for one read-only question", note: "fewest first" },
            anchor: "real",
            meta: {
                title: `A real prompt in intentic: ${real}% fewer tokens than Claude Code`,
                description: `One read-only question with ADEMark's prompts: ${tokensK(f.real.tokens.ours)} tokens for intentic, ${tokensK(f.real.tokens.claudeCode)} for Claude Code alone, with every run published.`,
            },
            post: `One real prompt in intentic takes ${real}% fewer tokens than in Claude Code alone, measured with ADEMark's prompts and scoring. Every run is published:`,
        },
        {
            id: "cost",
            path: resultPath("cost"),
            eyebrow: "B3 · Cost",
            figure: { value: cost, suffix: "%" },
            claim: "cheaper than Claude Code per real prompt.",
            placing: placingAmong(f, f.real.usdField, "cheapest"),
            chart: { standing: f.real.usdField, unit: "usd", title: "Dollars at ADEMark's prices", note: "cheapest first" },
            anchor: "real",
            meta: {
                title: `A real prompt in intentic costs ${cost}% less than in Claude Code`,
                description: `At ADEMark's API prices: ${dollars(f.real.usd.ours)} a real prompt for intentic, ${dollars(f.real.usd.claudeCode)} for Claude Code alone, with every run published.`,
            },
            post: `A real prompt in intentic costs ${cost}% less than in Claude Code alone at API prices, measured with ADEMark's prompts and scoring. Every run is published:`,
        },
    ];
};

/** The orchestrated build, kept beside the token results on every result page, marked when intentic is behind on it. */
const buildTile = (f: BenchFigures) => {
    const ratio = f.c1.oursMedian.minutes / f.c1.claudeCodeMedian.minutes;
    return {
        eyebrow: "C1 · Orchestrated build",
        figure: { value: Math.abs(Math.round((ratio - 1) * 100)), suffix: "%" },
        claim: ratio < 1 ? "faster than Claude Code on an orchestrated build." : "slower than Claude Code on an orchestrated build.",
        href: `${BENCHMARKS_PATH}#build`,
        behind: ratio >= 1,
    };
};

/** The signature every exhibit and card carries, so a screenshot cropped to it still says whose, how and when. */
export const signature = (measured: string) => ({
    site: "intentic.dev",
    note: `ADEMark's prompts and scoring, our runs · Opus 5.5 · ${measured}`,
});

/** The share row under a poster: one copy action, the networks a developer posts to, and the card itself. */
export const shareCopy = {
    label: "Share this result",
    copy: "Copy link",
    copied: "Link copied",
    native: "Share",
    networks: [
        { id: "x", label: "Post on X", href: ({ url, post }: SharePost) => `https://x.com/intent/post?text=${encodeURIComponent(post)}&url=${encodeURIComponent(url)}` },
        { id: "bluesky", label: "Post on Bluesky", href: ({ url, post }: SharePost) => `https://bsky.app/intent/compose?text=${encodeURIComponent(`${post} ${url}`)}` },
        { id: "linkedin", label: "Post on LinkedIn", href: ({ url }: SharePost) => `https://www.linkedin.com/sharing/share-offsite/?url=${encodeURIComponent(url)}` },
        { id: "hn", label: "Submit to HN", href: ({ url, title }: SharePost) => `https://news.ycombinator.com/submitlink?u=${encodeURIComponent(url)}&t=${encodeURIComponent(title)}` },
    ],
    image: "Download card",
};

/** What a share carries: the page's address, its title, and the post's words. */
export interface SharePost {
    url: string;
    title: string;
    post: string;
}

// ---------- the social card ----------

/** One bar of a card's chart, with its value already written and its length as a share of the longest. */
export interface BenchCardBar {
    name: string;
    value: string;
    share: number;
    kind: FieldBar["kind"];
}

/**
 * What a benchmark page hands its OpenGraph card (`<meta name="intentic:og-card">`, drawn by the site's
 * scripts/og-bench.mjs): the claim, its figure or figures, the field it is placed in and the signature. Built from the
 * same figures as the page, so the card cannot say what the page does not.
 */
export interface BenchCard {
    kind: "bench";
    eyebrow: string;
    /** One figure set large beside the claim, or a row of labelled ones. */
    figures: { value: string; label?: string }[];
    claim: string;
    placing?: string;
    chart: { title: string; note: string; bars: BenchCardBar[]; ref: number };
    signature: { url: string; note: string };
}

/** A field, the way a card draws it: every bar named and valued, lengths against the longest, the control's mark. */
export const cardChart = (field: FieldStanding, unit: "tokens" | "usd", title: string, note: string): BenchCard["chart"] => {
    const format = unit === "tokens" ? tokensK : dollars;
    const max = Math.max(...field.bars.map((bar) => bar.high ?? bar.value));
    const nameOf = (bar: FieldBar) => (bar.kind === "field" ? bar.name : fieldNames[bar.kind]);
    return {
        title,
        note,
        bars: field.bars.map((bar) => ({ name: nameOf(bar), value: format(bar.value), share: bar.value / max, kind: bar.kind })),
        ref: field.control.value / max,
    };
};

/** A shareable result's card. `url` is the page's address as the card prints it, without the scheme. */
export const resultCard = (result: ShareableResult, measured: string): BenchCard => ({
    kind: "bench",
    eyebrow: result.eyebrow,
    figures: [{ value: `${result.figure.value}${result.figure.suffix}` }],
    claim: result.claim,
    placing: result.placing,
    chart: cardChart(result.chart.standing, result.chart.unit, result.chart.title, result.chart.note),
    signature: { url: `intentic.dev${result.path}`, note: signature(measured).note },
});

/** A result's own page: the poster, the share row, and the rest of the run around it. */
export const resultPage = (f: BenchFigures, id: ResultId) => {
    const results = shareableResults(f);
    const result = results.find((each) => each.id === id);
    if (result === undefined) {
        throw new Error(`benchmarks: no shareable result "${id}".`);
    }
    return {
        result,
        back: { label: "All results", href: BENCHMARKS_PATH },
        method: { label: "See how it was measured", href: `${BENCHMARKS_PATH}#${result.anchor}` },
        more: {
            eyebrow: "The whole run",
            heading: c1Faster(f) ? "Every test, with every run behind it." : "Every test, including the one we lose.",
            lede: "The same build and method on each of ADEMark's tests, with every run and request log published.",
            action: { label: "Check every receipt", href: `${BENCHMARKS_PATH}#receipts` },
            tiles: [
                ...results.filter((each) => each.id !== id).map((each) => ({ eyebrow: each.eyebrow, figure: each.figure, claim: each.claim, href: each.path, behind: false })),
                buildTile(f),
            ],
        },
    };
};

/** The card for /benchmarks/ itself: the page's claim, its three figures, and the field for a "hi". */
export const overviewCard = (f: BenchFigures, measured: string): BenchCard => ({
    kind: "bench",
    eyebrow: "Benchmarks · ADEMark",
    figures: statsCopy(f).map((stat) => ({ value: `${stat.value}${stat.suffix}`, label: stat.label })),
    claim: "Fewer tokens than Claude Code, measured in the open.",
    chart: cardChart(f.hello.field, "tokens", "Tokens sent for “hi”", "fewest first"),
    signature: { url: `intentic.dev${BENCHMARKS_PATH}`, note: signature(measured).note },
});

/** Dates arrive written out by the page: when our runs were made, and when ADEMark published its figures. */
export const benchmarksPage = (f: BenchFigures, { measured, published }: { measured: string; published: string }) => ({
    hero: {
        eyebrow: "Benchmarks",
        heading: "Fewer tokens than Claude Code, measured in the open.",
        lede: "ADEMark's prompts and scoring, run by us beside Claude Code alone, with every run and request log published.",
        facts: [
            { label: "Measured", value: measured },
            { label: "intentic", value: `${f.build.label}${f.build.after === undefined ? "" : `, after ${f.build.after}`}`, href: f.build.commit === undefined ? undefined : benchLinks.commit(f.build.commit) },
            { label: "Model", value: "Opus 5.5, high effort" },
            { label: "Verified", value: "No: our runs, not ADEMark's" },
        ],
    },
    stripLabel: "The token tests at a glance",
    stats: statsCopy(f),
    /** Each shareable chart's link to the page it is shared from. */
    share: { label: "Share result", path: (id: ResultId) => resultPath(id) },
    ...tokenSections(f),
    build: buildSection(f),
    method: { eyebrow: "Method", heading: "How these runs differ from ADEMark's.", rows: methodRows(f, measured), open: "Open" },
    release: {
        heading: `What ${f.release.label} scored`,
        note: "The release before these changes, measured the same way on 30 November.",
        link: { label: "Its run", href: benchLinks.run(f.release.run) },
        rows: [
            { label: "Tokens per “hi”", value: `${tokensK(f.release.hello.ours)}, ${times(f.release.hello.ratio)} Claude Code alone` },
            { label: "Tokens per real prompt", value: `${tokensK(f.release.real.ours)}, ${times(f.release.real.ratio)} Claude Code alone` },
            { label: "Cost per real prompt", value: `${dollars(f.release.realUsd.ours)}, ${times(f.release.realUsd.ratio)} Claude Code alone` },
        ],
    },
    receipts: receiptsSection(f, published),
});
