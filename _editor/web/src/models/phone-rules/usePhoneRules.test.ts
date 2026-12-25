// The writes on one phone: shown at once, sent one after another so each names the revision the last one made, and a save
// that ran into somebody else's kept with what they changed until it is settled.
import "@intentic/testing/dom";
import { type PhoneRulesConfig, PhoneRulesConfigSchema, type PhoneRulesState, type PhoneSignalRow } from "@intentic/sandbox-contract/schemas/phone-rules";
import { unstubbed } from "@intentic/testing";
import { useQuery } from "@tanstack/vue-query";
import { nextTick, ref, shallowRef, watch } from "vue";
import { SandboxHttpError } from "../../client/sandbox/sandboxHttpError";
import { rpcKey } from "../../lib/queryKeys";
import { queryClient, UNPERSISTED } from "../../lib/queryPersistence";
import { inSetup, provided } from "../../testing/inSetup";
import { fakeSandboxRpc } from "../../testing/sandboxRpcFake";
import type { PhoneRulesApi } from "./usePhoneRules";

const readSignals = jest.fn<(input: { id: string; before?: unknown }) => Promise<{ signals: PhoneSignalRow[]; next?: number }>>();
jest.doMock("../../client/sandbox/sandboxRpc", () => ({ sandboxRpc: fakeSandboxRpc({ phoneRules: { signals: readSignals } }) }));
const { PHONE_RULES_API, usePhoneSignals, usePhoneWrites } = await import("./usePhoneRules");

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

// The one list the page reads, really cached: a write's answer lands in it, and a refresh finds what `stored` says.
const LIST = rpcKey(`phoneRules.list`);
let stored = state(1, CONFIG);

const api = unstubbed<PhoneRulesApi>(`phoneRules`, { save });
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

it(`takes a refused change off again and says the refusal`, async () => {
    save.mockRejectedValueOnce(new SandboxHttpError(400, `jo's agents here run commands`));
    const page = writes();
    expect(await page.save(tighten)).toBe(false);
    expect(page.config.value).toEqual(CONFIG);
    expect(page.stale.value).toBeUndefined();
    expect(page.failure.value?.detail).toBe(`jo's agents here run commands`);
});

it(`keeps an older page of one phone's history off the phone the page went on to`, async () => {
    const row = (key: string): PhoneSignalRow => unstubbed<PhoneSignalRow>(`signal`, { key });
    for (const [id, key] of [[`pixel`, `p2`], [`fold`, `f2`]] as const) {
        queryClient.setQueryData(rpcKey(`phoneRules.signals`, { id, limit: 50 }, UNPERSISTED), { signals: [row(key)], next: 2 });
    }
    const phone = ref(`pixel`);
    const page = inSetup(() => usePhoneSignals(phone));
    const keys = (): string[] => page.result.signals.value.map((signal) => signal.key);

    const answer = Promise.withResolvers<{ signals: PhoneSignalRow[]; next?: number }>();
    readSignals.mockReturnValueOnce(answer.promise);
    const asking = page.result.loadOlder();
    phone.value = `fold`;
    await nextTick();
    answer.resolve({ signals: [row(`p1`)] });
    await asking;
    expect(keys()).toEqual([`f2`]);

    // A last page with nothing in it ends the history rather than starting it over.
    readSignals.mockResolvedValueOnce({ signals: [] });
    await page.result.loadOlder();
    expect(readSignals.mock.calls.map(([asked]) => [asked.id, asked.before])).toEqual([[`pixel`, 2], [`fold`, 2]]);
    expect(page.result.hasOlder.value).toBe(false);
    page.stop();
});
