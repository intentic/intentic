import type { SetupReport } from "@intentic/api-contract";
import type { PrismaClient } from "@intentic/prisma";
import { stubGlobal, unstubAllGlobals } from "@intentic/testing/bun";
import type { Logger } from "pino";
import type { Config } from "../config.js";
import { MINUTE_MS } from "../durations.js";
import {
    mailUnwatchedSetupFailures,
    setupFailureKey,
    setupFailureMail,
    setupFailureVerdict,
    type SetupFailureRow,
    type SetupFailureVerdict,
} from "./setup-failure-email.js";

const NOW = new Date(`2026-10-12T14:40:00.000Z`);
const minutesAgo = (minutes: number): Date => new Date(NOW.getTime() - minutes * MINUTE_MS);

// The incident's own report: the orphaned install's failure, posted twenty minutes after its owner quit, remedy empty.
const DOWNLOAD_PROBLEM = `ghcr.io/intentic/sandbox:stable did not finish downloading in 3 attempts. That is most often the network. Docker said: failed to connect to the docker API at npipe:////./pipe/dockerDesktopLinuxEngine: The system cannot find the file specified.`;
const failedReport = (over: Partial<SetupReport> = {}): SetupReport => ({
    stage: `pulling-image`,
    failed: [{ check: `pull-image`, problem: DOWNLOAD_PROBLEM, remedy: `` }],
    at: minutesAgo(18).toISOString(),
    ...over,
});

const row = (over: Partial<SetupFailureRow> = {}): SetupFailureRow => ({
    id: `s1`,
    name: `My sandbox`,
    ownerId: `u1`,
    lastSeenAt: null,
    daemonUrl: null,
    setupCodeClaimedAt: minutesAgo(39),
    setupCodeExpiresAt: minutesAgo(9),
    setupReport: failedReport(),
    setupFailureEmailedFor: null,
    ...over,
});

// SAFETY: the sweep and sendMail log through these three methods and nothing else.
const logger: Logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() } as never;

// SAFETY: the module reads only these fields of the config: the web origin, Resend's pair, and what hostedEnabled reads.
const config = (): Config =>
    ({
        webOrigin: `https://app.test`,
        email: { apiKey: `re_test`, from: `intentic <no-reply@intentic.dev>` },
        ingress: { url: `https://ingress.sbx.test`, signingKey: `k`, zone: `sbx.test` },
        hosted: { flyApiToken: `fly`, flyOrg: `intentic` },
    }) as never;

afterEach(() => {
    unstubAllGlobals();
});

describe(`which setup failures earn their owner a mail`, () => {
    it(`a failure on a sandbox that never connected, quiet for ten minutes, is due, and never twice`, () => {
        const verdict = setupFailureVerdict(row(), NOW);
        expect(verdict).toMatchObject({ due: true, failedAt: minutesAgo(18), first: { check: `pull-image` } });
        expect(setupFailureVerdict(row({ setupFailureEmailedFor: verdict.due ? verdict.key : `` }), NOW)).toEqual({
            due: false,
            why: `already-mailed`,
        });
    });

    const reportedAt = (minutes: number): Partial<SetupFailureRow> => ({ setupReport: failedReport({ at: minutesAgo(minutes).toISOString() }) });
    it.each<[(SetupFailureVerdict & { due: false })[`why`], Partial<SetupFailureRow>]>([
        // Somebody may still be watching it.
        [`recent`, reportedAt(9)],
        // A deploy or a sweep that was down mails nothing stale.
        [`stale`, reportedAt(24 * 60 + 1)],
        [`no-failure`, { setupReport: { stage: `starting-sandbox`, failed: [], at: minutesAgo(12).toISOString() } }],
        [`no-failure`, { setupReport: null }],
        [`no-failure`, { setupReport: { stage: `nope` } }],
        // Somebody ran it again.
        [`claimed-since`, { setupCodeClaimedAt: minutesAgo(5) }],
        [`connected`, { lastSeenAt: minutesAgo(1) }],
        [`connected`, { daemonUrl: `https://sandbox-abc.sbx.test` }],
    ])(`is not due: %s %j`, (why, over) => {
        expect(setupFailureVerdict(row(over), NOW)).toEqual({ due: false, why });
    });

    // The incident's shape: an app restart started a second run beside the orphaned one, on the same claim.
    it(`two runs on one claim reporting the same failure are one failure; the next claim's failure is another`, () => {
        const claim = { setupCodeClaimedAt: minutesAgo(39), setupCodeExpiresAt: minutesAgo(9) };
        const early = setupFailureKey(claim, failedReport({ at: minutesAgo(30).toISOString() }));
        expect(setupFailureKey(claim, failedReport({ at: minutesAgo(15).toISOString() }))).toBe(early);
        expect(setupFailureKey({ ...claim, setupCodeClaimedAt: minutesAgo(14) }, failedReport())).not.toBe(early);
        // A different check failing in the same run is a different failure too.
        const other = failedReport({ failed: [{ check: `docker-running`, problem: `Docker is not running.`, remedy: `Start Docker Desktop.` }] });
        expect(setupFailureKey(claim, other)).not.toBe(early);
    });
});

it(`treats the machine's words and the sandbox's name in the mail as text`, () => {
    const report = failedReport({ failed: [{ check: `pull-image`, problem: `<b>docker</b> said no`, remedy: `` }] });
    const { html } = setupFailureMail(config(), {
        sandboxId: `s1`,
        sandboxName: `<script>alert(1)</script>`,
        report,
        first: report.failed[0]!,
        offerHosted: true,
    });
    expect(html).not.toContain(`<b>docker</b>`);
    expect(html).toContain(`&lt;b&gt;docker&lt;/b&gt;`);
    expect(html).not.toContain(`<script>`);
    expect(html).toContain(`"&lt;script&gt;alert(1)&lt;/script&gt;" is not set up yet`);
});

describe(`the sweep`, () => {
    type Owned = SetupFailureRow & { owner: { email: string; hostedSuspendedAt: Date | null } };
    const owned = (over: Partial<SetupFailureRow> = {}): Owned => ({ ...row(over), owner: { email: `owner@example.test`, hostedSuspendedAt: null } });

    const fakePrisma = (rows: Owned[], back = { sessions: 0, sandboxes: 0 }) => ({
        sandbox: {
            findMany: jest.fn().mockResolvedValue(rows),
            count: jest.fn().mockResolvedValue(back.sandboxes),
            update: jest.fn().mockResolvedValue({}),
        },
        session: { count: jest.fn().mockResolvedValue(back.sessions) },
    });
    // SAFETY: the sweep calls only these delegates' methods, each answering what its call selects.
    const asPrisma = (fake: ReturnType<typeof fakePrisma>): PrismaClient => fake as never;

    // What reached Resend, one parsed body per mail.
    const stubResend = (status = 200): { to: string; subject: string; html: string }[] => {
        const sent: { to: string; subject: string; html: string }[] = [];
        stubGlobal(`fetch`, (_url: string, init?: RequestInit) => {
            sent.push(JSON.parse(String(init?.body)));
            return Promise.resolve(new Response(`{}`, { status }));
        });
        return sent;
    };

    it(`mails the owner of a due failure once and stamps which failure it was, leaving the rest alone`, async () => {
        const sent = stubResend();
        const prisma = fakePrisma([owned({ id: `s1` }), owned({ id: `s2`, setupReport: failedReport({ at: minutesAgo(3).toISOString() }) })]);

        expect(await mailUnwatchedSetupFailures(asPrisma(prisma), config(), logger, NOW)).toEqual({ mailed: 1 });

        expect(sent).toHaveLength(1);
        expect(sent[0]).toMatchObject({ to: `owner@example.test`, subject: `Your intentic setup stopped at the download` });
        const due = setupFailureVerdict(row({ id: `s1` }), NOW);
        expect(prisma.sandbox.update).toHaveBeenCalledTimes(1);
        expect(prisma.sandbox.update).toHaveBeenCalledWith({
            where: { id: `s1` },
            data: { setupFailureEmailedAt: NOW, setupFailureEmailedFor: due.due ? due.key : `` },
        });
        expect(sent[0]?.html).toContain(`machine=hosted`);
    });

    it.each([
        [`signed in`, { sessions: 1, sandboxes: 0 }],
        [`made or brought up another sandbox`, { sessions: 0, sandboxes: 1 }],
    ])(`does not mail an owner who %s since the failure`, async (_what, back) => {
        const sent = stubResend();
        const prisma = fakePrisma([owned()], back);
        expect(await mailUnwatchedSetupFailures(asPrisma(prisma), config(), logger, NOW)).toEqual({ mailed: 0 });
        expect(sent).toHaveLength(0);
        expect(prisma.sandbox.update).not.toHaveBeenCalled();
    });

    it(`does not stamp a mail that was not sent, so the next pass tries again`, async () => {
        stubResend(500);
        const prisma = fakePrisma([owned()]);
        expect(await mailUnwatchedSetupFailures(asPrisma(prisma), config(), logger, NOW)).toEqual({ mailed: 0 });
        expect(prisma.sandbox.update).not.toHaveBeenCalled();
    });

    it(`offers our servers only to an owner the hosted lane would take`, async () => {
        const sent = stubResend();
        const suspended = { ...owned(), owner: { email: `owner@example.test`, hostedSuspendedAt: minutesAgo(600) } };
        await mailUnwatchedSetupFailures(asPrisma(fakePrisma([suspended])), config(), logger, NOW);
        expect(sent).toHaveLength(1);
        expect(sent[0]?.html).not.toContain(`machine=hosted`);
    });
});
