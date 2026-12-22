// The writes on one phone: shown at once, sent one after another so each names the revision the last one made, and a save
// that ran into somebody else's kept with what they changed until it is settled.
import "@intentic/testing/dom";
import { type PhoneRulesConfig, PhoneRulesConfigSchema, type PhoneRulesState } from "@intentic/sandbox-contract/schemas/phone-rules";
import { unstubbed } from "@intentic/testing";
import { useQuery } from "@tanstack/vue-query";
import { shallowRef, watch } from "vue";
import { SandboxHttpError } from "../../client/sandbox/sandboxHttpError";
import { rpcKey } from "../../lib/queryKeys";
import { queryClient } from "../../lib/queryPersistence";
import { inSetup, provided } from "../../testing/inSetup";
import { PHONE_RULES_API, type PhoneRulesApi, usePhoneWrites } from "./usePhoneRules";

const CONFIG: PhoneRulesConfig = { managed: false, rules: [], report: { usage: false, apps: false }, agent: { minutesPerDay: 0, tighten: false } };
const state = (revision: number, config: PhoneRulesConfig): PhoneRulesState => ({
    phone: `pixel`,
    config,
    organisation: [],
    exceptions: [],
    closures: [],
    asks: [],
    revision,
    givenToday: 0,
    manages: true,
});

type Save = Parameters<PhoneRulesApi[`save`]>[0];
const saved = async ({ id: _id, revision = 0, ...config }: Save): Promise<PhoneRulesState> =>
    state(revision + 1, PhoneRulesConfigSchema.parse(config));
const save = jest.fn(saved);
const time = jest.fn(async (_asked: { id: string; rule: string; minutes: number; why?: string | undefined }) => ({ outcome: `asked` as const }));

// The one list the page reads, really cached: a write's answer lands in it, and a refresh finds what `stored` says.
const LIST = rpcKey(`phoneRules.list`);
let stored = state(1, CONFIG);

const api = unstubbed<PhoneRulesApi>(`phoneRules`, { save, time });
let leave = (): void => undefined;
const writes = () => {
    const page = inSetup(
        () => {
            const list = useQuery({ queryKey: LIST, queryFn: async () => ({ phones: [stored] }) }, queryClient);
            // Handed on as a page hands its phone to a component: a render behind the cache.
            const shown = shallowRef(list.data.value?.phones[0]);
            watch(list.data, (now) => (shown.value = now?.phones[0]), { flush: `post` });
            return usePhoneWrites(() => shown.value);
        },
        { provides: [provided(PHONE_RULES_API, api)] },
    );
    leave = page.stop;
    return page.result;
};
const switchUsage = (config: PhoneRulesConfig): PhoneRulesConfig => ({ ...config, report: { ...config.report, usage: true } });
const tighten = (config: PhoneRulesConfig): PhoneRulesConfig => ({ ...config, agent: { ...config.agent, tighten: true } });

beforeEach(() => {
    stored = state(1, CONFIG);
    queryClient.setQueryData(LIST, { phones: [stored] });
    save.mockReset().mockImplementation(saved);
    time.mockClear();
});
afterEach(() => {
    leave();
    queryClient.clear();
});

it(`shows two presses at once and sends the second against the revision the first made`, async () => {
    const page = writes();
    const both = Promise.all([page.save(switchUsage), page.save(tighten)]);
    expect(page.config.value).toMatchObject({ report: { usage: true }, agent: { tighten: true } });
    expect(await both).toEqual([true, true]);
    expect(save.mock.calls.map(([sent]) => sent.revision)).toEqual([1, 2]);
    // The second carries the first's change rather than the record it was pressed over.
    expect(save.mock.calls[1]?.[0]).toMatchObject({ report: { usage: true }, agent: { tighten: true } });
    expect(page.saving.value).toBe(false);
});

it(`keeps a save that ran into another with what was changed, and sends it again over that on a yes`, async () => {
    const theirs = state(5, { ...CONFIG, managed: true });
    stored = theirs;
    save.mockRejectedValueOnce(new SandboxHttpError(409, `changed`));
    const page = writes();
    expect(await page.save(tighten)).toBe(false);
    expect(page.stale.value).toMatchObject({ before: CONFIG, now: theirs.config });
    expect(page.config.value).toEqual(theirs.config);
    page.settleStale(true);
    await page.save((config) => config);
    expect(page.stale.value).toBeUndefined();
    expect(save.mock.calls[1]?.[0]).toMatchObject({ revision: 5, managed: true, agent: { tighten: true } });
});

it(`drops the change when the reader keeps theirs`, async () => {
    stored = state(5, CONFIG);
    save.mockRejectedValueOnce(new SandboxHttpError(409, `changed`));
    const page = writes();
    await page.save(tighten);
    page.settleStale(false);
    expect(page.stale.value).toBeUndefined();
    expect(save).toHaveBeenCalledTimes(1);
});

it(`takes a refused change off again and says the refusal`, async () => {
    save.mockRejectedValueOnce(new SandboxHttpError(400, `jo's agents here run commands`));
    const page = writes();
    expect(await page.save(tighten)).toBe(false);
    expect(page.config.value).toEqual(CONFIG);
    expect(page.stale.value).toBeUndefined();
    expect(page.failure.value).toBeDefined();
});

it(`sends a request for time with its reason only when there is one`, async () => {
    const page = writes();
    expect(await page.time(`videos`, 30, ``)).toEqual({ outcome: `asked` });
    await page.time(`videos`, 30, `the final`);
    expect(time.mock.calls).toEqual([
        [{ id: `pixel`, rule: `videos`, minutes: 30 }],
        [{ id: `pixel`, rule: `videos`, minutes: 30, why: `the final` }],
    ]);
});
