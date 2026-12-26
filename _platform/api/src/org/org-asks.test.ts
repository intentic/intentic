import type { OrgAskBody } from "@intentic/api-contract/ingress";
import { CONNECT_TOKEN_HEADER } from "@intentic/api-contract/ingress";
import { waitFor } from "@intentic/testing/bun";
import { sha256Hex } from "@intentic/sandbox-contract/tunnel-ids";
import { call } from "@orpc/server";
import { Hono } from "hono";
import type { Logger } from "pino";
import { testConfig } from "../testing.js";
import { mailWaitingAsks } from "./org-asks.js";
import { orgPolicyForToken } from "./org-policy.js";
import { orgPolicyHttpRoutes } from "./org-policy-http.js";
import { orgRoutes } from "./org.routes.js";
import { CLERK, DEPUTY, IT, started } from "./org-world.testing.js";

/* THE APPROVAL PATH AS THE PLATFORM KEEPS IT: what a sandbox asks for, what an admin's answer opens and where, and the
 * answer reaching the daemon that is holding a call open for it. Over the two doors a daemon has and the console's routes. */

const LOCKED = { sections: { secrets: `locked`, environment: `locked` } } as const;
const secrets = (by: string, why?: string): OrgAskBody => ({ ask: { section: `secrets`, title: `Change secrets`, by, ...(why === undefined ? {} : { why }) } });
const tool = (need: string): OrgAskBody => ({ ask: { section: `environment`, need, title: `Add ffmpeg`, by: CLERK } });

// The organisation with its sandboxes bound, reached the way their daemons reach it, each by its connect token.
const bound = async () => {
    const state = await started(LOCKED);
    const { asks: asked } = state;
    state.boxes.push({ ...state.boxes[0]!, id: `sbx-3`, name: `sbx-3`, tokenDigest: `digest-sbx-3` });
    for (const box of state.boxes) {
        box.tokenDigest = sha256Hex(`token-${box.id}`);
    }
    await state.bind();
    await state.bind(`sbx-3`);
    const host = new Hono<{ Variables: { logger: Logger } }>();
    host.use(`*`, async (c, next) => {
        // SAFETY: the routes log lines and nothing else.
        c.set(`logger`, { info: jest.fn(), warn: jest.fn() } as unknown as Logger);
        await next();
    });
    host.route(`/`, orgPolicyHttpRoutes({ config: testConfig(), prisma: state.prisma, wakeSignals: state.wakeSignals }));
    const post = async (sandbox: string, path: string, body: object): Promise<Response> =>
        host.request(path, {
            method: `POST`,
            headers: { [CONNECT_TOKEN_HEADER]: `token-${sandbox}`, "content-type": `application/json` },
            body: JSON.stringify(body),
        });
    const asks = async (body: OrgAskBody, sandbox = `sbx-1`) => (await post(sandbox, `/sandbox/org-ask`, body)).status;
    const policyIn = async (sandbox = `sbx-1`) => (await orgPolicyForToken(state.prisma, sha256Hex(`token-${sandbox}`), 1))?.policy;
    const answer = (askId: string, given: `once` | `hour` | `sandbox` | `everyone` | `declined`, by = state.admin, note?: string) =>
        call(orgRoutes.answerAsk, { orgId: state.orgId, askId, answer: given, ...(note === undefined ? {} : { note }) }, by);
    const waiting = async (by = state.admin) => (await state.see(by)).asks?.filter((ask) => ask.answer === undefined);
    return { ...state, asked, post, asks, policyIn, answer, waiting };
};

describe(`what a sandbox asks its organisation`, () => {
    it(`waits on the console with who asked, where and why; the same ask again is one ask with the newer reason`, async () => {
        const { asks, waiting, as, add, admin } = await bound();
        expect(await asks(secrets(CLERK))).toBe(200);
        expect(await asks(secrets(CLERK, `the supplier's key`))).toBe(200);
        expect(await asks(secrets(DEPUTY))).toBe(200);
        expect(await asks(tool(`need-1`))).toBe(200);
        expect(await asks(tool(`need-1`))).toBe(200);
        expect(await waiting()).toMatchObject([
            { section: `secrets`, by: CLERK, why: `the supplier's key`, sandboxId: `sbx-1`, sandboxName: `sbx-1` },
            { section: `secrets`, by: DEPUTY },
            { section: `environment`, need: `need-1`, title: `Add ffmpeg` },
        ]);
        // Counted where the console is reached from, for an admin alone.
        await add(CLERK);
        expect((await call(orgRoutes.list, undefined, admin)).orgs).toMatchObject([{ waiting: 3 }]);
        expect((await call(orgRoutes.list, undefined, as(CLERK))).orgs[0]).not.toHaveProperty(`waiting`);
        expect(await waiting(as(CLERK))).toBeUndefined();
    });

    it(`is refused from a personal sandbox, an unknown one, and one that already has too many waiting`, async () => {
        const { asks, post } = await bound();
        expect(await asks(secrets(CLERK), `sbx-2`)).toBe(409);
        expect(await asks(secrets(CLERK), `nobody`)).toBe(404);
        expect((await post(`sbx-1`, `/sandbox/org-ask`, { ask: { section: `telepathy`, title: `x`, by: CLERK } })).status).toBe(400);
        for (let at = 0; at < 40; at += 1) {
            expect(await asks(tool(`need-${at}`))).toBe(200);
        }
        expect(await asks(tool(`need-40`))).toBe(429);
        expect(await asks(tool(`need-7`))).toBe(200);
    });

    it(`is taken back by the card it was for, unless an admin answered it first`, async () => {
        const { asks, waiting, answer, see } = await bound();
        await asks(tool(`need-1`));
        expect(await asks({ withdraw: `need-1` })).toBe(200);
        expect(await waiting()).toEqual([]);
        await asks(tool(`need-2`));
        const [second] = (await waiting()) ?? [];
        await answer(second?.id ?? ``, `once`);
        await asks({ withdraw: `need-2` });
        expect((await see()).asks).toMatchObject([{ need: `need-2`, answer: `once`, answeredBy: IT }]);
    });

    it(`mails the admins once for a burst, not once each`, async () => {
        const { asks, orgs, add } = await bound();
        await add(DEPUTY, `admin`);
        await asks(secrets(CLERK));
        await asks(tool(`need-1`));
        const mailed = orgs[0]?.asksMailedAt;
        expect(mailed).toBeInstanceOf(Date);
        await asks(tool(`need-2`));
        expect(orgs[0]?.asksMailedAt).toEqual(mailed as Date);
    });

    // An admin who answers the mailed ask at once and leaves was never told of one that came a minute later.
    it(`mails what arrived just after a mail once a while has passed, and what was answered or mailed already not again`, async () => {
        const state = await bound();
        const mailedNeeds = (): (string | null)[] => state.asked.filter(({ mailedAt }) => mailedAt !== null).map(({ need }) => need);
        await state.asks(tool(`need-1`));
        await waitFor(() => expect(mailedNeeds()).toEqual([`need-1`]));
        await state.answer((await state.waiting())?.[0]?.id ?? ``, `once`);
        await state.asks(tool(`need-2`));

        const deps = { prisma: state.prisma, config: testConfig(), logger: state.admin.context.logger };
        const later = (minutes: number): Date => new Date(Date.now() + minutes * 60_000);
        await mailWaitingAsks(deps, later(2));
        expect(mailedNeeds()).toEqual([`need-1`]);
        await mailWaitingAsks(deps, later(11));
        expect(mailedNeeds()).toEqual([`need-1`, `need-2`]);

        const last = state.orgs[0]?.asksMailedAt;
        await mailWaitingAsks(deps, later(60));
        expect(state.orgs[0]?.asksMailedAt).toEqual(last as Date);
    });
});

describe(`an admin's answer`, () => {
    it(`opens the section for an hour, or for good, in that sandbox alone, and ending it closes it`, async () => {
        const { asks, waiting, answer, policyIn, see, admin, orgId } = await bound();
        await asks(secrets(CLERK));
        const [first] = (await waiting()) ?? [];
        await answer(first?.id ?? ``, `hour`);
        const opened = (await policyIn())?.allowed ?? [];
        expect(opened).toMatchObject([{ section: `secrets` }]);
        expect(Math.round((Date.parse(opened[0]?.until ?? ``) - Date.now()) / 60_000)).toBe(60);
        // Not there, and not in the policy itself.
        expect((await policyIn(`sbx-3`))?.allowed).toBeUndefined();
        expect(await see()).toMatchObject({ policy: LOCKED, policyVersion: 1, sandboxes: [{ opened: [{ askId: first?.id, section: `secrets` }] }, { opened: [] }] });

        await asks(secrets(DEPUTY), `sbx-3`);
        const [second] = (await waiting()) ?? [];
        await answer(second?.id ?? ``, `sandbox`);
        expect((await policyIn(`sbx-3`))?.allowed).toEqual([{ section: `secrets` }]);
        await call(orgRoutes.endAsk, { orgId, askId: second?.id ?? `` }, admin);
        expect((await policyIn(`sbx-3`))?.allowed).toBeUndefined();
    });

    it(`that opens it for everyone changes the policy, and answers whoever else waited for the same`, async () => {
        const { asks, waiting, answer, policyIn, see } = await bound();
        await asks(secrets(CLERK));
        await asks(secrets(DEPUTY), `sbx-3`);
        await asks(tool(`need-1`));
        const [first] = (await waiting()) ?? [];
        const org = await answer(first?.id ?? ``, `everyone`);
        expect(org).toMatchObject({ policyVersion: 2, policy: { sections: { secrets: `open`, environment: `locked` } } });
        expect(await waiting()).toMatchObject([{ section: `environment` }]);
        expect((await policyIn(`sbx-3`))?.asks).toMatchObject([{ by: DEPUTY, answer: `everyone`, answeredBy: IT }]);
        expect((await see()).sandboxes?.map(({ opened }) => opened)).toEqual([[], []]);
    });

    it(`reaches the sandbox with its words, and is given once, by an admin, in a way the ask allows`, async () => {
        const { asks, waiting, answer, policyIn, as, add } = await bound();
        await add(CLERK);
        await add(DEPUTY, `admin`);
        await asks(secrets(CLERK));
        const [ask] = (await waiting()) ?? [];
        const id = ask?.id ?? ``;
        await expect(answer(id, `declined`, as(CLERK))).rejects.toMatchObject({ code: `FORBIDDEN` });
        // A person asked for a section, so there is no one thing to allow once.
        await expect(answer(id, `once`)).rejects.toMatchObject({ code: `BAD_REQUEST` });
        await answer(id, `declined`, as(DEPUTY), `use the shared one`);
        await expect(answer(id, `hour`)).rejects.toMatchObject({ code: `CONFLICT`, message: expect.stringContaining(DEPUTY) });
        expect((await policyIn())?.asks).toMatchObject([{ id, answer: `declined`, answeredBy: DEPUTY, note: `use the shared one` }]);
        expect((await policyIn())?.allowed).toBeUndefined();
    });

    it(`goes with the sandbox when the organisation gives it up`, async () => {
        const { asks, waiting, answer, admin, orgId, bind, policyIn } = await bound();
        await asks(secrets(CLERK));
        const [first] = (await waiting()) ?? [];
        await answer(first?.id ?? ``, `sandbox`);
        await call(orgRoutes.unbindSandbox, { orgId, sandboxId: `sbx-1` }, admin);
        expect(await policyIn()).toBeNull();
        expect(await asks(secrets(CLERK))).toBe(409);
        await bind();
        expect((await policyIn())?.allowed).toBeUndefined();
    });
});

describe(`the ask a daemon holds open`, () => {
    const held = async (state: Awaited<ReturnType<typeof bound>>, waitMs: number) => {
        const { tag } = (await (await state.post(`sbx-1`, `/sandbox/org-policy`, { applied: 1 })).json()) as { tag: string };
        return { tag, again: state.post(`sbx-1`, `/sandbox/org-policy`, { applied: 1, tag, waitMs }) };
    };

    it(`is answered the moment an admin answers, and not before`, async () => {
        const state = await bound();
        await state.asks(secrets(CLERK));
        const { tag, again } = await held(state, 20_000);
        await waitFor(() => expect(state.wakeSignals.waiting()).toBe(1));
        const [ask] = (await state.waiting()) ?? [];
        await state.answer(ask?.id ?? ``, `hour`);
        // Held for longer than this test may run: only the admin's answer ends it.
        const answer = (await (await again).json()) as { tag: string; policy: object };
        expect(answer).toMatchObject({ policy: { allowed: [{ section: `secrets` }] } });
        expect(answer.tag).not.toBe(tag);
    });

    it(`comes back unmoved when its time is up, and never waits for a personal sandbox or without a tag`, async () => {
        const state = await bound();
        const { tag, again } = await held(state, 80);
        expect(((await (await again).json()) as { tag: string }).tag).toBe(tag);
        // Either one waiting would outlast the test.
        await state.post(`sbx-2`, `/sandbox/org-policy`, { waitMs: 20_000 });
        await state.post(`sbx-1`, `/sandbox/org-policy`, { applied: 1, waitMs: 20_000 });
        expect(state.wakeSignals.waiting()).toBe(0);
    });
});
