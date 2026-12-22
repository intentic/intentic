// Require an explicit cron timezone; use reactive kit locale formatters and forbid daemon-local date component reads.
// UTC day buckets are valid but their binding or nearby comment must say UTC to distinguish them from the reader's local day.
// Browser-local component reads are valid. Exempt browser-fingerprint files: they deliberately set a fake timezone.

// The one module allowed to spell any of this: it is the definition the rest of the tree is measured against.
const SHARED_TIME = "_shared/sandbox-contract/src/time/zone.ts";
// The kit's formatter module, and the one place `toLocale*` belongs.
const KIT_FORMAT = "_editor/ui/src/lib/format.ts";
// Dressing a browser profile as somewhere it is not. Deliberate, and the opposite of every rule above.
const FINGERPRINTING = ["_sandbox/sandbox/src/browser/sessions/", "_sandbox/sandbox/src/exit/exit-countries"];
// The public site is rendered to static HTML at build time, in one language, with no reader and no kit to reach for.
// `toLocaleDateString` there is the right tool, and the reactive-formatter argument does not apply to it.
const STATIC_SITE = "_site/site/";

// Where a `Date`'s local components mean the CONTAINER's clock rather than a reader's. Browser and extension-view code
// is excluded by omission: there, local components are the reader's own clock and are the correct thing to read.
const DAEMON_ROOTS = ["_sandbox/sandbox/src/", "_platform/api/src/", "_devices/"];

const LOCAL_COMPONENTS = /\.(?:get|set)(?:Hours|Minutes|Seconds|Date|Month|FullYear|Day)\(/;
const BARE_CRON = /new Cron\(\s*[^,)]+\)/;
// Dates only. `.toLocaleString()` on a NUMBER is a different subject (thousands separators) and belongs to `format-tiers`
// (doors.rules.mjs), which owns every number and date the editor and the extensions show; a bare `toLocaleString` counts
// only when the line also handles a Date.
const TO_LOCALE = /\.toLocale(?:Date|Time)String\(|new Date\([^)]*\)\s*\.toLocaleString\(/;
const UTC_DAY = /toISOString\(\)\s*\.\s*(?:slice|substring)\(\s*0\s*,\s*10\s*\)/;

const exempt = (path) => path === SHARED_TIME || FINGERPRINTING.some((prefix) => path.startsWith(prefix));
const isDaemon = (path) => DAEMON_ROOTS.some((prefix) => path.startsWith(prefix));
// A test may say what a wrong answer looks like; that is its job. Fixtures and assertions are not shipped behaviour.
const isTest = (path) =>
    /\.(?:test|spec|integration\.test)\.[cm]?tsx?$/.test(path) || path.includes("/testing/") || path.includes("/fixture/") || path.endsWith(".testing.ts");

const CRON = "Cron evaluated in whatever zone the process happens to be in";
const LOCALE = "Date formatting outside the kit, frozen at module load";
const CONTAINER = "The container's clock read as if it were a person's";
const UTC_DAYS = "UTC day buckets whose name does not say UTC";

const readsIn = (path, line, nearby) => [
    ...(BARE_CRON.test(line) && !line.includes("cronOptions") && !line.includes("timezone")
        ? [{ heading: CRON, why: "give croner a zone (cronOptions(zoneOf(trigger, sandbox))), or it uses this process's" }]
        : []),
    ...(TO_LOCALE.test(line) && path !== KIT_FORMAT && !path.startsWith(STATIC_SITE)
        ? [{ heading: LOCALE, why: "format through the kit (formatDate/formatDateTime/formatDayMonth), which follows the reader's language" }]
        : []),
    ...(LOCAL_COMPONENTS.test(line) && isDaemon(path)
        ? [{ heading: CONTAINER, why: "local Date components here read the container's UTC clock, not anybody's; use civilDayIn/wallClockIn with a zone" }]
        : []),
    // The name, or a comment on it or just above it, has to carry the word. A bucket called `utcDay` explains itself at
    // every call site; one called `dateOf` explains itself nowhere.
    ...(UTC_DAY.test(line) && !/utc/i.test(nearby) ? [{ heading: UTC_DAYS, why: "a UTC day bucket whose name does not say UTC; name it (utcDayOf, utcDay) or say why here" }] : []),
];

export const rules = [
    {
        id: "time-zones",
        subjects: (path) => /\.(?:ts|tsx|vue|mts)$/.test(path) && !exempt(path) && !isTest(path),
        allow: false,
        find: (text, path) => {
            const lines = text.split("\n");
            return lines.flatMap((line, index) => {
                // What a finding can be answered BY: a comment on the line or in the two above it. Two, not one, because
                // the explanations worth writing here run to a sentence and wrap. The rule is "say which clock"; saying
                // it is how a line passes. `zone-checked:` is the explicit form, kept deliberately literal so it reads as
                // a claim somebody made rather than a general-purpose silencer.
                const nearby = [line, lines[index - 1] ?? "", lines[index - 2] ?? ""].join("\n");
                // PROSE IS NOT A CALL SITE. Every rule here matches source text, and the comments this repo writes quote
                // the very shapes being banned: the module that exists to give croner a zone opens by naming
                // `new Cron(expr)` as the thing it replaces. Flagging that would make the check punish the documentation
                // it asked for. A comment can still ANSWER a finding: the lookback above reads these lines.
                const prose = /^\s*(?:\/\/|\*|\/\*|<!--)/.test(line);
                return prose || nearby.includes("zone-checked:") ? [] : readsIn(path, line, nearby).map((site) => ({ line: index + 1, ...site }));
            });
        },
        heading: CRON,
    },
];
