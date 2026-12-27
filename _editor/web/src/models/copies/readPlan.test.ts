import type { CopyPlan } from "@intentic/sandbox-contract/schemas/sandbox-copies";
import { SandboxHttpError } from "../../client/sandbox/sandboxHttpError";
import { type CopyCalls, HereSilent, readPlan, type ReadingStep, SourceSilent, SourceTooOld } from "./readPlan";

const PLAN = { token: `plan-1` } as CopyPlan;

const reading = (
    offers: (() => Promise<string>)[],
    asleep = false,
    paused = (_given: AbortController): void => undefined,
    here: Partial<CopyCalls> = {},
) => {
    const given = new AbortController();
    const said: string[] = [];
    const steps: ReadingStep[] = [];
    let clock = 0;
    const calls: CopyCalls = {
        request: async () => `who I am`,
        offerAt: (sandboxId, request) => {
            said.push(`offer ${sandboxId} ${request}`);
            return (offers.length > 1 ? offers.shift()! : offers[0]!)();
        },
        plan: async (offer, from) => {
            said.push(`plan ${offer} of ${from.sandboxId} ${from.name}`);
            return PLAN;
        },
        wake: async (sandboxId) => void said.push(`wake ${sandboxId}`),
        pause: async (ms) => {
            clock += ms;
            paused(given);
        },
        ...here,
    };
    return {
        said,
        steps,
        answer: readPlan(
            calls,
            { id: `home`, name: `Home`, asleep },
            given.signal,
            (step) => void steps.push(step),
            () => clock,
        ),
    };
};

const silent = () => Promise.reject(new TypeError(`Failed to fetch`));
const refused = (status: number) => () => Promise.reject(new SandboxHttpError(status, `no`));

describe(`reading what another sandbox has`, () => {
    it(`carries the two words between them`, async () => {
        const { said, steps, answer } = reading([async () => `sealed`]);
        expect(await answer).toBe(PLAN);
        expect(said).toEqual([`offer home who I am`, `plan sealed of home Home`]);
        expect(steps).toEqual([`reading`, `reading`]);
    });

    it(`wakes one that sleeps, and waits for it to come up`, async () => {
        const { said, steps, answer } = reading([silent, refused(502), async () => `sealed`], true);
        expect(await answer).toBe(PLAN);
        expect(said[0]).toBe(`wake home`);
        expect(said.filter((line) => line.startsWith(`offer`))).toHaveLength(3);
        expect(steps).toEqual([`waking`, `reading`]);
    });

    it(`gives up on one that never answers, saying that is what it is`, async () => {
        await expect(reading([silent], true).answer).rejects.toBeInstanceOf(SourceSilent);
        await expect(reading([silent]).answer).rejects.toBeInstanceOf(SourceSilent);
    });

    it(`asks nothing more of it once the reader gave up`, async () => {
        const { said, answer } = reading([silent], true, (given) => given.abort());
        await expect(answer).rejects.toMatchObject({ name: `AbortError` });
        expect(said.filter((line) => line.startsWith(`offer`))).toHaveLength(1);
    });

    it(`says it is this sandbox that went silent, before the other one is asked or after`, async () => {
        const before = reading([async () => `sealed`], false, undefined, { request: silent });
        await expect(before.answer).rejects.toBeInstanceOf(HereSilent);
        expect(before.said).toEqual([]);
        await expect(reading([async () => `sealed`], false, undefined, { plan: silent }).answer).rejects.toBeInstanceOf(HereSilent);
        await expect(reading([async () => `sealed`], false, undefined, { plan: refused(400) }).answer).rejects.toBeInstanceOf(SandboxHttpError);
    });

    it(`tells a sandbox from before copying apart, and passes a refusal on in its own words`, async () => {
        await expect(reading([refused(404)], true).answer).rejects.toBeInstanceOf(SourceTooOld);
        await expect(reading([refused(403)]).answer).rejects.toMatchObject({ status: 403 });
    });
});
