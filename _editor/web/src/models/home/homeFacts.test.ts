import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import { orderedSandboxes, workLedger, workStage } from "./homeFacts";

type Work = Parameters<typeof workStage>[0];
const worker = (overrides: Partial<Work> = {}): Work => ({ id: `worker`, status: `ready`, updatedAt: 10, startedBy: `agent:home`, ...overrides });
const check = (kind: `review` | `test`, status: AgentSummary[`status`], at: number): Work =>
    worker({ id: kind, status, updatedAt: at, fresh: { of: `worker`, by: `home`, kind, at } });

test(`the reader's own sandboxes lead by name, and an arranged order wins, one it does not name yet following it`, () => {
    const roster = [
        { id: `a`, name: `zeta`, tier: `viewer` },
        { id: `b`, name: `Mail`, tier: `owner` },
        { id: `c`, name: `box 10`, tier: `owner` },
        { id: `d`, name: `Alpha`, tier: `writer` },
        { id: `e`, name: `box 2`, tier: `owner` },
    ];
    expect(orderedSandboxes(roster).map((box) => box.id)).toEqual([`e`, `c`, `b`, `d`, `a`]);
    expect(orderedSandboxes(roster, [`a`, `gone`, `b`]).map((box) => box.id)).toEqual([`a`, `b`, `e`, `c`, `d`]);
});

describe(`home ledger`, () => {
    test(`running or newly finished checks show the kind being judged, under a worker that is not running itself`, () => {
        expect(workStage(worker({ status: `running` }), [check(`test`, `running`, 20)], undefined, 30)).toBe(`working`);
        expect(workStage(worker(), [check(`review`, `running`, 5)], undefined, 30)).toBe(`reviewing`);
        expect(workStage(worker(), [check(`review`, `idle`, 20), check(`test`, `idle`, 30)], undefined, 30)).toBe(`testing`);
        expect(workStage(worker(), [check(`test`, `idle`, 5)], undefined, 30)).toBe(`held`);
        expect(workStage(worker(), [check(`test`, `idle`, 20)], undefined, 30_021)).toBe(`held`);
    });
    test(`merged children follow a later home landing, never an earlier one`, () => {
        const merged = worker({ status: `landed`, updatedAt: 20 });
        expect(workStage(merged, [], worker({ id: `home`, status: `landed`, updatedAt: 10 }), 30)).toBe(`merged`);
        expect(workStage(merged, [], worker({ id: `home`, status: `landed`, updatedAt: 30 }), 30)).toBe(`landed`);
        expect(workStage(worker({ status: `error` }), [], undefined, 30)).toBe(`waiting`);
    });
    test(`the ledger carries the home landing subject after acceptance`, () => {
        const accepted = worker({ status: `landed`, updatedAt: 20, landedMessage: { subject: `fix: checkout` } });
        const home = worker({
            id: `home`,
            startedBy: undefined,
            status: `landed`,
            updatedAt: 30,
            landedMessage: { subject: `feat: accepted checkout` },
        });
        expect(workLedger([accepted, home], `home`, 30).map((row) => [row.stage, row.subject])).toEqual([[`landed`, `feat: accepted checkout`]]);
        expect(workLedger([accepted], `home`, 30).map((row) => [row.stage, row.subject])).toEqual([[`merged`, `fix: checkout`]]);
    });
    test(`checks belong under their worker only when this home requested them`, () => {
        const rows = workLedger(
            [
                worker(),
                check(`review`, `idle`, 20),
                worker({ id: `unrelated`, startedBy: `agent:other` }),
                worker({ id: `foreign`, fresh: { of: `worker`, by: `other`, kind: `test`, at: 30 } }),
            ],
            `home`,
            30,
        );
        expect(rows.map((row) => ({ id: row.worker.id, checks: row.checks.map((item) => item.id), stage: row.stage }))).toEqual([
            { id: `worker`, checks: [`review`], stage: `reviewing` },
        ]);
    });
});
