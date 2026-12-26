import type { LocalRepairMessage, LocalRepairSession, LocalRepairTool } from "../../app/environments/localHost";
import { rawLog, readTool, repairHoldsRail, repairVerdict, summaryMessages, toolLook } from "./repairSession";

/* Repair's page reads what `ic` printed into rows, and sums the session into one headline. Every shape here is one `ic`
   prints (sandbox/fix/report.rs `result_line`, engine/commands.rs `status_json`). */

const result = (slug: string, checks: readonly Record<string, string>[], outcome = `needs-you`): string =>
    JSON.stringify({ slug, report: { source: `app`, machine: `pc`, os: `windows`, stage: `done`, outcome, checks } });

const tool = (name: string, state: LocalRepairTool[`state`], detail?: string, approvalId?: string): LocalRepairTool => ({
    name,
    state,
    summary: `${name} summary`,
    detail,
    approvalId,
});
const session = (state: LocalRepairSession[`state`], ...tools: LocalRepairTool[]): LocalRepairSession => ({
    state,
    messages: tools.map((row): LocalRepairMessage => ({ id: row.name, role: `tool`, text: row.summary, tool: row })),
});

const HEALTHY = tool(`doctor`, `done`, result(`kind-otter`, [{ id: `docker`, label: `Docker engine`, state: `ok` }], `healthy`));
const BROKEN = tool(
    `doctor`,
    `done`,
    result(`kind-otter`, [{ id: `daemon`, label: `Daemon health`, state: `fail`, problem: `no answer.`, fix: `consent` }]),
);
const WARNED = tool(`doctor`, `done`, result(`kind-otter`, [{ id: `disk`, state: `warn` }]));
const NO_DOCKER = tool(`engine_status`, `failed`, `Docker is not running.`);
const ASKING = tool(`fix`, `needsApproval`, undefined, `ok-1`);

const reports = (detail: string) => {
    const read = readTool(tool(`doctor`, `done`, detail));
    return read.kind === `doctor` ? read.reports.map((report) => `${report.slug}:${report.checks.map((check) => check.id).join(`,`)}`) : read.kind;
};

it.each<[string, string, ReturnType<typeof reports>]>([
    [
        `one report per sandbox, past the progress lines`,
        [`intentic-fix: {"slug":"a","doing":"Checking"}`, result(`a`, [{ id: `docker`, state: `ok` }]), result(`b`, [])].join(`\n`),
        [`a:docker`, `b:`],
    ],
    [`an array of results`, `[${result(`a`, [{ id: `docker`, state: `ok` }])}]`, [`a:docker`]],
    [`a bare report`, JSON.stringify({ checks: [{ id: `docker`, state: `ok` }] }), [`:docker`]],
    [
        `all but a check it cannot read`,
        result(`a`, [
            { id: `docker`, state: `ok` },
            { id: `odd`, state: `exploded` },
        ]),
        [`a:docker`],
    ],
    [`a sentence as its text`, `Docker is not running.`, `text`],
    [`a long output as nothing, for the raw view`, `line\n`.repeat(50), `none`],
])(`reads %s out of a doctor's output`, (_case, detail, expected) => {
    expect(reports(detail)).toEqual(expected);
});

it(`reads the engine's state, whatever it leaves out`, () => {
    const engine = { engine: `intentic`, installed: true, running: false, held: true, version: `0.9.4` };
    expect(readTool(tool(`engine_status`, `done`, JSON.stringify({ ...engine, distro: `x` })))).toEqual({ kind: `engine`, engine });
    expect(readTool(tool(`engine_status`, `done`, `{"engine":"dockerDesktop","version":null}`))).toMatchObject({
        kind: `engine`,
        engine: { installed: false },
    });
});

// A change waiting for the reader's Allow outranks everything; a check that could not finish is a problem, never "fine".
it.each<[string, LocalRepairSession, ReturnType<typeof repairVerdict>[`tone`], boolean]>([
    [`a change waiting on the reader`, session(`waiting`, BROKEN, ASKING), `warning`, true],
    [`Repair thinking`, session(`thinking`, BROKEN), `info`, true],
    [`a tool running`, session(`idle`, HEALTHY, tool(`engine_status`, `running`)), `info`, true],
    [`nothing yet`, session(`idle`), `neutral`, false],
    [`a failed check`, session(`idle`, BROKEN), `danger`, false],
    [`a doctor's later all-clear`, session(`idle`, BROKEN, HEALTHY), `success`, false],
    [`a warning`, session(`idle`, WARNED), `warning`, false],
    [`a tool that could not finish`, session(`idle`, HEALTHY, NO_DOCKER), `danger`, false],
    [`no doctor's word`, session(`idle`, tool(`sandbox_logs`, `done`, `ok`)), `neutral`, false],
])(`sums up %s, and keeps the rail while Repair works or waits`, (_case, given, tone, holds) => {
    expect([repairVerdict(given).tone, repairHoldsRail(given)]).toEqual([tone, holds]);
});

it(`wears a doctor's worst finding on its card, and leaves the running tool to the headline`, () => {
    expect([toolLook(BROKEN).tone, toolLook(WARNED).tone, toolLook(HEALTHY).tone]).toEqual([`danger`, `warning`, `success`]);
    const running = session(`thinking`, HEALTHY, tool(`engine_status`, `running`));
    expect(summaryMessages(running).map((message) => message.id)).toEqual([`doctor`]);
    expect(rawLog(running)).toContain(`[engine_status · running]`);
});
