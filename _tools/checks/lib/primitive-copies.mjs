// The primitive-tiers rule, doors.rules.mjs's `primitive-tiers` entry, kept here for its table of hand-rolled copies:
// each shape that began a copy of a job one shared door now does, where it applies, and the door to use instead.
import { packages } from "./repo.mjs";

const PRIMITIVE_CODE = /\.(ts|tsx|mts|js|mjs|vue)$/;
// A suite and its fixtures stand code up by hand on purpose, and a declaration file holds no code. The repository's own
// scripts, harnesses and test runners run under plain node before anything is built, so the shared doors in
// @intentic/base are not theirs to reach.
const PRIMITIVE_EXEMPT = /(\.(test|spec|bench)\.[cm]?[jt]sx?$|(^|\/)testing\.ts$|\.testing\.ts$|\.d\.[cm]?ts$)/;
// turbo-cache runs under plain node on the CI fleet host, and extension-example's seed is copied out as a repository of
// its own: neither can reach @intentic/base.
const TOOLING = /^(_tools\/(checks|scripts|testing|oxlint|e2e|perf|constants|turbo-cache|extension-example)\/|_site\/|_[a-z]+\/[^/]+\/scripts\/)/;

// Workspace packages that depend on @intentic/base at run time: only their code can be told to import its helpers.
const BASE_USERS = packages.filter(({ pkg }) => pkg.dependencies?.[`@intentic/base`] !== undefined).map(({ name }) => `${name}/`);
const reachesBase = (path) => BASE_USERS.some((dir) => path.startsWith(dir));

// The editor's own code, which has the kit: the web app, the kit itself, the desktop shell and the share view.
const EDITOR_KIT = /^_editor\/(?:web|ui|desktop-app|share-view)\/src\//;
// The kit's own clocks: the poll, the shared readout clock, and the motion that rests a hidden loop.
const CLOCK_HOMES = new Set([`_editor/ui/src/composables/usePoll.ts`, `_editor/ui/src/composables/useNow.ts`, `_editor/ui/src/motion/rest.ts`]);
// The editor code that can reach an onScreen: the web app and the desktop shell each keep one, and the kit's own
// followers of visibility (the poll, the readout clock, the motion) take it as a `visible` source.
const SCREEN_READERS = /^_editor\/(?:web|ui|desktop-app)\/src\//;
const SCREEN_HOMES = new Set([
    `_editor/web/src/workbench/window/onScreen.ts`,
    `_editor/desktop-app/src/onScreen.ts`,
    `_editor/ui/src/composables/usePoll.ts`,
    `_editor/ui/src/composables/useNow.ts`,
    `_editor/ui/src/motion/rest.ts`,
]);

// Each copy: what it matches, where it applies, which file is the door itself, and the door to name in the finding.
const COPIES = [
    {
        id: `header-only body cap`,
        // A route reading the declared length to cap a body: a chunked request declares none.
        pattern: /\.header\(\s*["'`]content-length["'`]\s*\)/gi,
        within: (path) => path.startsWith(`_sandbox/sandbox/src/`),
        door: `readBoundedJson / readBoundedText / readBoundedBytes (_sandbox/sandbox/src/http/bounded-body.ts)`,
    },
    {
        id: `hand-rolled JSON fetch`,
        // A call to another service whose answer is read as JSON a few lines on: no deadline, a timeout and a refused
        // connection read alike, and an error page quoted whole.
        pattern: /(?:\bglobalThis\.|(?<![\w$.]))fetch\((?:[^\n]*\n){0,6}?[^\n]*?(?<!\b(?:req|request))\.json\(\)/g,
        within: (path) => path.startsWith(`_sandbox/sandbox/src/`) && !path.startsWith(`_sandbox/sandbox/src/http/`),
        door: `fetchJson (@intentic/base/fetch-json), which has a deadline, tells a timeout from a transport failure and bounds the error body it quotes`,
    },
    {
        id: `local hop-by-hop list`,
        // A list of headers to drop that spells the hop-by-hop ones itself.
        pattern:
            /["'`](?:proxy-authorization|transfer-encoding)["'`][^;]{0,400}?["'`]keep-alive["'`]|["'`]keep-alive["'`][^;]{0,400}?["'`](?:proxy-authorization|transfer-encoding)["'`]/gs,
        within: (path) => path !== `_sandbox/sandbox/src/http/forward-headers.ts`,
        door: `forwardHeaders (_sandbox/sandbox/src/http/forward-headers.ts)`,
    },
    {
        id: `".." prefix containment`,
        // `relative(...).startsWith("..")` reads an entry named `..stash` as a climb out of the root.
        pattern: /\.startsWith\(\s*(["'`])\.\.\1\s*\)/g,
        within: () => true,
        door: `isInside / insideRel (@intentic/base/contained), or a segment test`,
    },
    {
        id: `inline sleep`,
        // A timer promise that ignores abort and holds the process open. A wait ends on the event that settles it, not
        // on a clock: a known instant is a timer at that instant (nudgedPass), a timer that stays is a fallback whose
        // comment names the event it backs up, and a fixed sleep becomes a cap.
        pattern: /new Promise(?:<[^>]*>)?\(\s*\(?\s*([\w$]+)\s*\)?\s*=>\s*\{?\s*(?:void\s+)?setTimeout\(\s*\1\b/g,
        within: () => true,
        door: `sleep (@intentic/base/async), which resolves on abort and can unref`,
    },
    {
        id: `timer race`,
        // A promise raced against a timer made in the same expression: the timer outlives the race it lost, holding the
        // process open, and a reject-on-timeout one fires into nothing.
        pattern: /\bPromise\.race\(\s*\[(?:(?!\]\s*\))[\s\S]){0,600}?(?<![\w$])(?:setTimeout|sleep|delay)\s*\(/g,
        within: (path) => reachesBase(path),
        door: `within (@intentic/base/async), which clears its timer however the race ends`,
    },
    {
        id: `raw daemon interval`,
        // A loop on a clock in the daemon: a slow run overlaps the next, nothing unrefs it, and a pass that an event
        // could start waits out its beat instead.
        pattern: /\bsetInterval\s*\(/g,
        within: (path) => path.startsWith(`_sandbox/sandbox/src/`) && path !== `_sandbox/sandbox/src/workload/nudged-pass.ts`,
        door: `startPeriodic (@intentic/base/async), which never overlaps its runs and is unref'd, or nudgedPass (workload/nudged-pass.ts) for a pass events and due instants drive`,
    },
    {
        id: `card deadline`,
        // A card that refuses when a clock fires instead of waiting for its answer.
        pattern: /\bdeadlineMs\s*:/g,
        within: (path, text) => path.startsWith(`_sandbox/sandbox/src/`) && text.includes(`raiseRequest(`),
        door: `no deadline: a card waits (guard/card-offers.ts), and a call that cannot wait holds it with guard/held-asks.ts`,
    },
    {
        id: `raw browser storage`,
        // localStorage/sessionStorage throw where site data is off and over quota, and a key outside a declared scope
        // survives sign-out.
        pattern: /\b(?:localStorage|sessionStorage)\.(?:getItem|setItem|removeItem|clear|key)\s*\(/g,
        within: (path) => (path.startsWith(`_editor/`) || path.startsWith(`_extensions/`)) && path !== `_editor/ui/src/lib/browserStorage.ts`,
        door: `@intentic/ui/storage, with the key declared device, account or sandbox scope`,
    },
    {
        id: `raw editor interval`,
        // A clock in the editor: a hidden tab's interval is throttled to a minute or more, so a reader coming back waits
        // out a stale beat, and a wait with no end ticks for as long as the page is open.
        pattern: /\bsetInterval\s*\(/g,
        within: (path) => EDITOR_KIT.test(path) && !CLOCK_HOMES.has(path),
        door: `usePoll (@intentic/ui) for a wait, which keeps one clock, ends, and looks again the moment the window is seen; useNow for a readout's clock`,
    },
    {
        id: `raw visibility read`,
        // The document's word on whether it is seen: a Windows webview hidden in the tray still says visible.
        pattern: /["'`]visibilitychange["'`]|\.visibilityState\b/g,
        within: (path) => SCREEN_READERS.test(path) && !SCREEN_HOMES.has(path),
        door: `onScreen (the web's workbench/window/onScreen.ts, the desktop shell's src/onScreen.ts), which also hears the desktop app say a window is in the tray, where its webview still reports visible`,
    },
    {
        id: `promisified execFile`,
        // The daemon has process-tiers; everywhere else the same shape kills only the child and buffers without limit.
        pattern: /\bpromisify\(\s*execFile\s*\)/g,
        within: (path) => !path.startsWith(`_sandbox/sandbox/`),
        door: `runBounded / execBounded (@intentic/base/process)`,
    },
    {
        id: `inline errorMessage`,
        // The one-line reading of a thrown value, spelled again where it is caught.
        pattern: /\binstanceof Error\s*\?\s*([\w$]+)\.message\s*:\s*(?:String\(\s*\1\s*\)|`\$\{\s*\1\s*\}`)/g,
        within: (path) => reachesBase(path) && path !== `_tools/base/src/errors.ts`,
        door: `errorMessage (@intentic/base/errors)`,
    },
    {
        id: `hand-cut label`,
        // A label cut to a width by hand: a cut through a surrogate pair, the `…` past the limit, control and bidi
        // characters kept. One in a template (`${s.slice(0, n)}…`, `{{ s.slice(0, n) }}…`) or concatenated. A hash or id
        // prefix (a literal width of 12 or less) and an excerpt that says what it cut (`… (`, `… [`) are not labels.
        pattern:
            /\.slice\(\s*0\s*,(?!\s*(?:\d|1[0-2])\s*\))(?:[^()]|\([^()]*\))+\)(?:\.trim(?:End)?\(\))?(?:\s*\}\}?|\s*\+\s*)["'`]?(?:…|\.\.\.|\\u2026)(?![ \t]?[([])/g,
        within: (path) => /\.(?:ts|mts|tsx|vue)$/.test(path) && reachesBase(path),
        door: `oneLine (@intentic/base/one-line), which cuts by code point, keeps the … inside the limit and strips control and bidi characters`,
    },
    {
        id: `local isRecord`,
        // A local guard for a plain object; base's also refuses an array.
        pattern: /\b(?:const|function)\s+[\w$]+\s*=?\s*\(\s*[\w$]+\s*:\s*unknown\s*\)\s*:\s*[\w$]+\s+is\s+Record<string,\s*unknown>/g,
        within: (path) => reachesBase(path) && path !== `_tools/base/src/text/escape.ts`,
        door: `isRecord (@intentic/base/escape)`,
    },
    {
        id: `hand-rolled atomic write`,
        // A file written under one name and renamed over another: a failure leaves the staging file behind.
        pattern: /\bwriteFile(?:Sync)?\(\s*([^,]+?)\s*,[\s\S]{0,300}?\brename(?:Sync)?\(\s*\1\s*,/g,
        within: (path) => reachesBase(path) && path !== `_tools/base/src/node/fs.ts`,
        door: `writeFileAtomic / writeFileAtomicSync (@intentic/base/fs)`,
    },
];

// One door per concern, since a safeguard written twice drifts: one copy gains a fix, a size cap or a Windows retry and
// the other keeps the bug. 2026-10-12: a sweep found about seventy jobs done by independent copies, each missing a
// safeguard another had; fixing every copy in place was rejected, since the next fix would again reach only some. The
// same holds one level up: a domain concept (a turn the daemon starts, a promised wake, the owner's yes, whether the
// sandbox is busy) is wired through one path, not a store or door per feature. This entry holds the hand-rolled shapes
// that began most of the copies the shared mechanisms replaced, each named with the door to use instead. Read by shape,
// line by line, like the other tier checks; a comment is not a site. Standing sites are held per file in
// baselines/primitive-tiers.json, which may only shrink; a site that is right says why with
// `// allow(primitive-tiers): <reason>` (lib/allow.mjs).
export const primitiveTiers = {
    roots: [`_*`],
    subjects: (path) => PRIMITIVE_CODE.test(path) && !PRIMITIVE_EXEMPT.test(path) && !TOOLING.test(path),
    ratchet: true,
    // Comments say what a shape is without being one: blank them, keeping offsets so line numbers still match.
    comments: `code`,
    patterns: COPIES.map(({ id, pattern, within, door }) => ({ reach: pattern, within, why: () => `${id}: use ${door}` })),
    report: {
        heading: `a hand-rolled copy of a job that has one shared door, or say why with // allow(primitive-tiers): <reason>`,
        baseline: (key, count, allowed) => [`${key}: ${count} hand-rolled site(s), the baseline allows ${allowed}`],
        vouched: ({ files, standing }) => `${files} source files read: no new hand-rolled copy (${standing} standing, held by the baseline)`,
    },
};
