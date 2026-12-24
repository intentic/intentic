import type { CapabilityContribution } from "@intentic/extension-manifest";
import type { CapabilityProbe } from "@intentic/sandbox-contract/schemas/capabilities";
import { askService, CheckRefused, checksFirst, type ConnectRun, followApply } from "./connectRun";

const RUN: ConnectRun = { id: `github`, adding: true, service: `GitHub`, checks: true, step: `check` };
const connector = (probe: unknown): CapabilityContribution => ({ kind: `cli`, probe }) as unknown as CapabilityContribution;

describe(`whom the check asks`, () => {
    it(`asks a connector whose manifest says how, and the kinds the daemon speaks to itself`, () => {
        expect(checksFirst(`cli`, connector({ url: `https://api.github.com/user` }))).toBe(true);
        expect(checksFirst(`mcp`, undefined)).toBe(true);
        expect(checksFirst(`endpoint`, undefined)).toBe(true);
        expect(checksFirst(`cli`, connector(undefined))).toBe(false);
        expect(checksFirst(`device`, undefined)).toBe(false);
    });

    it(`leaves a delegated sign-in alone, whose check would spend the token it is about to store`, () => {
        expect(checksFirst(`cli`, connector({ url: `https://api.test/me`, oauth: { url: `https://api.test/token`, form: { grant_type: `refresh_token` } } }))).toBe(false);
    });
});

describe(`asking`, () => {
    const input = { id: `github`, kind: `cli` as const, config: {} };
    const answering = (said: Partial<CapabilityProbe>) => async (): Promise<CapabilityProbe> => ({ ok: true, checked: true, message: `said`, ...said });

    it(`throws the service's own words when it says no`, async () => {
        const refused = askService(input, answering({ ok: false, message: `GitHub answered 401` }));
        await expect(refused).rejects.toBeInstanceOf(CheckRefused);
        await expect(refused).rejects.toThrow(`GitHub answered 401`);
    });

    it(`holds nothing up where no answer could be had`, async () => {
        expect(await askService(input, answering({ ok: false, checked: false }))).toBeUndefined();
        expect(await askService(input, async () => { throw new Error(`offline`); })).toBeUndefined();
    });
});

it(`keeps the setup's words, and offers the terminal it runs in without opening it`, () => {
    const lines: string[] = [];
    let progress: ConnectRun | undefined = { ...RUN, step: `apply`, who: `acme` };
    const report = {
        line: (text: string): void => void lines.push(text),
        progress: (next: ConnectRun | ((last: ConnectRun | undefined) => ConnectRun)): void => {
            progress = typeof next === `function` ? next(progress) : next;
        },
    };
    const follow = followApply(report as Parameters<typeof followApply>[0], RUN);

    follow({ kind: `log`, message: `Writing the skill…` });
    follow({ kind: `terminal`, session: `job-1` });
    follow({ kind: `error`, message: `said by the notice` });

    expect(lines).toEqual([`Writing the skill…`]);
    expect(progress).toEqual({ ...RUN, step: `apply`, who: `acme`, session: `job-1` });
});
