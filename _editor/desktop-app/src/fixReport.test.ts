import { consentChecks, endFix, EXIT_CONSENT, EXIT_RESTART, type FixView, foldFixLine, isCheckId, parseFixLine, SAID_KEPT, startFix, verdictOf } from "./fixReport";

// Lines as `ic sandbox fix <slug> --json` writes them on stdout: progress while it works, one final line per sandbox.
// Progress comes in both spellings the app accepts: wrapped in `{ slug, report }`, and the report's own fields at the top.
const SLUG = `sandbox-3f2a9c1d7e4b`;
const DISK = { id: `disk`, label: `Disk space`, state: `ok` };
const CONTAINER = { id: `container`, label: `Sandbox container`, state: `warn`, problem: `The container is stopped.`, remedy: `Say yes and ic starts it.`, fix: `consent` };
const docker = (state: string) => ({ id: `docker-app`, label: `Docker Desktop`, state });

const progress = (said: unknown): string => `intentic-fix: ${JSON.stringify(said)}`;
const final = (report: object, slug = SLUG): string => JSON.stringify({ slug, report });
const RUN = [
    progress({ slug: SLUG, report: { stage: `checking`, checks: [docker(`fail`), DISK] } }),
    progress({ stage: `fixing`, doing: `Starting Docker Desktop`, checks: [{ id: `docker-app`, state: `fixing` }] }),
    progress({ checks: [docker(`ok`), CONTAINER] }),
    final({ source: `app`, machine: `rog`, stage: `done`, outcome: `needs-you`, checks: [docker(`ok`), DISK, CONTAINER] }),
];

const fold = (lines: readonly string[]): FixView => lines.reduce((held, line) => foldFixLine(held, `stdout`, line), startFix(SLUG));
const ended = (lines: readonly string[], code: number | null, timedOut = false) => endFix(fold(lines), { code, timedOut });

describe(`reading one line of ic's stdout`, () => {
    it.each([
        [`wrapped in its slug`, RUN[0], { kind: `progress`, slug: SLUG, report: { stage: `checking`, checks: [docker(`fail`), DISK] } }],
        [`the report itself`, RUN[1], { kind: `progress`, report: { stage: `fixing`, doing: `Starting Docker Desktop`, checks: [{ id: `docker-app`, state: `fixing` }] } }],
        [`the machine's own`, progress({ slug: null, stage: `checking`, doing: null }), { kind: `progress`, report: { stage: `checking` } }],
        [`padded by a Windows pipe`, `  ${progress({ stage: `checking` })}\r`, { kind: `progress`, report: { stage: `checking` } }],
        [`words it has never heard of`, progress({ stage: `rebooting`, checks: [{ ...DISK, state: `degraded`, fix: `vendor` }] }), { kind: `progress`, report: { stage: `rebooting`, checks: [{ ...DISK, state: `degraded`, fix: `vendor` }] } }],
        [`checks it cannot key, fields that are no strings`, progress({ checks: [{ label: `No id` }, { id: `` }, { id: `wsl`, state: 3, label: null }] }), { kind: `progress`, report: { checks: [{ id: `wsl` }] } }],
    ])(`reads a progress line: %s`, (_, line, read) => {
        expect(parseFixLine(line ?? ``)).toEqual(read as ReturnType<typeof parseFixLine>);
    });

    it.each([
        ``,
        `Checking this device...`,
        `intentic-requirement: {"id":"docker-desktop","action":"fix"}`,
        // Cut short when the pipe closed mid-write.
        `intentic-fix: {"stage":"fix`,
        `intentic-fix: ["checking"]`,
        `intentic-fix: null`,
        `{"slug":"${SLUG}"}`,
        `{"slug":"${SLUG}","report":"done"}`,
        `[{"slug":"work"}]`,
    ])(`passes over what is no part of the report: %s`, (line) => {
        expect(parseFixLine(line)).toBeUndefined();
    });
});

describe(`folding a run into the view`, () => {
    it(`keeps the latest word on each check on its first row, and what it is doing until the stage moves on`, () => {
        const view = fold(RUN.slice(0, 3));
        expect(view).toMatchObject({ stage: `fixing`, doing: `Starting Docker Desktop`, checks: [docker(`ok`), DISK, CONTAINER] });
        const asking = foldFixLine(view, `stdout`, progress({ stage: `asking`, checks: [{ id: `disk` }, { id: `tunnel` }] }));
        expect(asking.doing).toBeUndefined();
        expect(asking.checks).toEqual([docker(`ok`), DISK, CONTAINER, { id: `tunnel`, label: `tunnel`, state: `` }]);
    });

    it(`takes the final report as the whole of it, and nothing about another sandbox`, () => {
        const other = [progress({ slug: `work`, report: { stage: `fixing` } }), final({ stage: `done`, outcome: `healthy`, checks: [] }, `work`)];
        expect(fold(other)).toEqual(startFix(SLUG));
        expect(fold([progress({ checks: [{ id: `gone`, state: `fail` }] }), RUN[3] ?? ``, ...other])).toMatchObject({
            final: true,
            reported: true,
            stage: `done`,
            outcome: `needs-you`,
            checks: [docker(`ok`), DISK, CONTAINER],
        });
    });

    it(`keeps ic's last few words on stderr, and nothing of them as the report`, () => {
        const said = [...Array.from({ length: SAID_KEPT + 2 }, (_, index) => `line ${index}`), `   `];
        expect(said.reduce((held, line) => foldFixLine(held, `stderr`, line), startFix(SLUG)).said).toEqual(said.slice(2, -1));
        expect(foldFixLine(startFix(SLUG), `stderr`, RUN[0] ?? ``)).toMatchObject({ checks: [], reported: false });
    });
});

// An ic with no report to give cannot fix yet, whatever its exit code; progress with no final line still ran.
it.each([
    [`running until the command answers`, fold(RUN), { kind: `running` }],
    [`an ic from before the fix`, ended([], 0), { kind: `unsupported` }],
    [`stopped at the app's limit`, ended(RUN.slice(0, 2), null, true), { kind: `stopped` }],
    [`more only the person can do`, ended(RUN, 1), { kind: `ended`, outcome: `needs-you`, code: 1 }],
    [`a yes to give`, ended(RUN, EXIT_CONSENT), { kind: `ended`, outcome: `needs-you`, code: 3, next: `consent` }],
    [`a restart to do`, ended(RUN, EXIT_RESTART), { kind: `ended`, outcome: `needs-you`, code: 4, next: `restart` }],
    [`no final line`, ended(RUN.slice(0, 2), 0), { kind: `ended`, code: 0 }],
])(`gives the verdict: %s`, (_, view, verdict) => {
    expect(verdictOf(view)).toEqual(verdict as ReturnType<typeof verdictOf>);
});

it(`offers a yes per check ic can close with one, once the run has ended, and never for an id that is no plain token`, () => {
    expect(consentChecks(fold(RUN))).toEqual([]);
    const risky = [`--yes`, `a,b`, `wsl`].map((id) => ({ ...CONTAINER, id }));
    const lines = [final({ stage: `done`, outcome: `needs-you`, checks: [...risky, { ...CONTAINER, id: `disk`, fix: `you` }] })];
    expect(consentChecks(ended(lines, EXIT_CONSENT)).map((check) => check.id)).toEqual([`wsl`]);
    expect([`docker-app`, `wsl.features_2`, `x`.repeat(64)].filter(isCheckId)).toHaveLength(3);
    expect([``, `-x`, `--accept`, `.hidden`, `_x`, `a b`, `a,b`, `a/b`, `a\nb`, `x`.repeat(65)].filter(isCheckId)).toEqual([]);
});
