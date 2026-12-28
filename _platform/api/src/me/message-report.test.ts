import type { MessageReport } from "@intentic/api-contract";
import type { PrismaClient } from "@intentic/prisma";
import { call } from "@orpc/server";
import { operatorTables, type ProblemRow } from "../admin/operator-problems.testing.js";
import type { Config } from "../config.js";
import type { OrpcContext } from "../context.js";
import { meRoutes } from "./me.routes.js";

/* A REPORTED MESSAGE, against an in-memory allowance table and a mail service that keeps what it was handed: it reaches
 * every operator as text, is kept nowhere else, is limited per account, and is refused when nobody could be mailed. */

// SAFETY: a test double standing in for a type it implements only the part of that this route calls; a call outside
// that part fails the test loudly rather than passing.
const stand = <T>(double: object): T => double as T;

interface Sent {
    readonly to: string;
    readonly subject: string;
    readonly html: string;
}

const mailService = (refuses: (to: string) => boolean = () => false): Sent[] => {
    const sent: Sent[] = [];
    jest.spyOn(globalThis, `fetch`).mockImplementation(
        Object.assign(
            async (_url: RequestInfo | URL, init?: RequestInit) => {
                const mail: Sent = JSON.parse(String(init?.body));
                if (refuses(mail.to)) {
                    return new Response(`no such address`, { status: 422 });
                }
                sent.push(mail);
                return new Response(`{}`);
            },
            { preconnect: fetch.preconnect },
        ),
    );
    return sent;
};

const world = (over: { emails?: string; apiKey?: string } = {}) => {
    const rows = new Map<string, { count: number; windowStart: Date }>();
    const signInCodeAllowance = {
        findUnique: async ({ where }: { where: { key: string } }) => rows.get(where.key) ?? null,
        createMany: async ({ data }: { data: { key: string; count: number; windowStart: Date }[] }) => {
            for (const { key, count, windowStart } of data) {
                rows.set(key, { count, windowStart });
            }
            return { count: data.length };
        },
        // One more in a window that is open: the only update a report asks for within its hour.
        updateMany: async ({ where }: { where: { key: string; count: { lt: number } } }) => {
            const row = rows.get(where.key);
            if (row === undefined || row.count >= where.count.lt) {
                return { count: 0 };
            }
            rows.set(where.key, { ...row, count: row.count + 1 });
            return { count: 1 };
        },
    };
    const logged: unknown[] = [];
    const problems: ProblemRow[] = [];
    const log = (...said: unknown[]) => void logged.push(said);
    const config = stand<Config>({
        webOrigin: `https://app.example.dev`,
        admin: { emails: over.emails ?? `ops@example.dev, second@example.dev` },
        email: { apiKey: over.apiKey ?? `re_test`, from: `intentic <mail@example.dev>` },
    });
    const as = (id: string): OrpcContext =>
        stand<OrpcContext>({
            prisma: stand<PrismaClient>({ signInCodeAllowance, ...operatorTables(problems) }),
            config,
            user: { id, email: `${id}@x.test`, name: id, image: null, emailVerified: true },
            logger: { info: log, warn: log, error: log },
        });
    return { as, logged, problems };
};

const REPORT: MessageReport = { reason: `dangerous`, text: `Mix <b>the two</b> in a closed room.` };

afterEach(() => jest.restoreAllMocks());

describe(`me.reportMessage`, () => {
    it(`mails every operator the message as text, one bad address not costing the others theirs, and logs none of it`, async () => {
        const sent = mailService((to) => to.startsWith(`gone@`));
        const { as, logged, problems } = world({ emails: `gone@example.dev, ops@example.dev, second@example.dev` });
        expect(await call(meRoutes.reportMessage, REPORT, { context: as(`user-1`) })).toEqual({ ok: true });
        expect(sent.map((mail) => mail.to)).toEqual([`ops@example.dev`, `second@example.dev`]);
        expect(sent[0]?.html).toContain(`Mix &lt;b&gt;the two&lt;/b&gt; in a closed room.`);
        expect(sent[0]?.html).toContain(`user-1@x.test`);
        expect(JSON.stringify(logged)).not.toContain(`closed room`);
        // The operators' list says there is one, and neither its words nor whose.
        expect(problems.map((problem) => problem.title)).toEqual([`A message was reported`]);
        expect(JSON.stringify(problems)).not.toMatch(/closed room|x\.test/u);
    });

    it.each([
        [`no operator is named`, { emails: `` }],
        [`the platform sends no mail`, { apiKey: `` }],
    ])(`is refused where %s, since the mail is its only copy`, async (_why, over) => {
        const sent = mailService();
        const { as, logged } = world(over);
        await expect(call(meRoutes.reportMessage, REPORT, { context: as(`user-1`) })).rejects.toMatchObject({ code: `SERVICE_UNAVAILABLE` });
        expect(sent).toEqual([]);
        expect(JSON.stringify(logged)).not.toContain(`closed room`);
    });

    it(`takes ten an hour from one account, and another account's still go`, async () => {
        const sent = mailService();
        const { as } = world({ emails: `ops@example.dev` });
        for (let count = 0; count < 10; count += 1) {
            await call(meRoutes.reportMessage, REPORT, { context: as(`user-1`) });
        }
        await expect(call(meRoutes.reportMessage, REPORT, { context: as(`user-1`) })).rejects.toMatchObject({ code: `TOO_MANY_REQUESTS` });
        await call(meRoutes.reportMessage, REPORT, { context: as(`user-2`) });
        expect(sent).toHaveLength(11);
    });
});
