import { PHONE_SILENT_AFTER_MS, type PhoneRulesFacts, type PhoneRulesState } from "@intentic/sandbox-contract/schemas/phone-rules";
import { holdingDetail, holdingOf } from "./holding";

// What a phone's page answers first.

const NOW = 10 * PHONE_SILENT_AFTER_MS;
const held: PhoneRulesFacts = { revision: 3, management: `accepted`, enforcement: `managed`, watching: true };
const phone = (overrides: Partial<PhoneRulesState> = {}): PhoneRulesState => ({
    phone: `pixel`,
    config: {
        managed: true,
        rules: [{ id: `r`, kind: `block`, enabled: true, apps: { only: [`a.b`] }, act: `stop` }],
        report: { usage: false, apps: false },
        agent: { minutesPerDay: 0, tighten: false },
    },
    organisation: [],
    exceptions: [],
    closures: [],
    asks: [],
    revision: 3,
    givenToday: 0,
    held,
    supported: true,
    heardAt: NOW - 1_000,
    manages: true,
    ...overrides,
});
const stateOf = (overrides: Partial<PhoneRulesState>): string => holdingOf(phone(overrides), NOW).state;
const config = (overrides: Partial<PhoneRulesState[`config`]>): PhoneRulesState[`config`] => ({ ...phone().config, ...overrides });

test(`a managed phone that said yes holds its rules, and one its settings can switch off says that`, () => {
    expect(holdingOf(phone(), NOW)).toEqual({ state: `held`, tone: `success`, unsent: false });
    expect(stateOf({ config: config({ managed: false }), held: { ...held, management: `none`, enforcement: `basic` } })).toBe(`basic`);
});

test(`what makes the rest moot is said first`, () => {
    expect(stateOf({ supported: false, heardAt: undefined })).toBe(`unsupported`);
    expect(stateOf({ heardAt: undefined, held: undefined })).toBe(`unheard`);
    // Silent wins over an answer still waited for: nobody is there to give it.
    expect(stateOf({ heardAt: NOW - PHONE_SILENT_AFTER_MS - 1, held: { ...held, management: `pending` } })).toBe(`silent`);
    expect(stateOf({ held: { ...held, management: `pending`, enforcement: `basic` } })).toBe(`pending`);
    expect(stateOf({ held: { ...held, management: `declined` } })).toBe(`declined`);
});

test(`a phone let go from here is not released until it hears of it, and says that once`, () => {
    const letting = { config: config({ managed: false }), revision: 9 };
    expect(holdingOf(phone(letting), NOW)).toEqual({ state: `releasing`, tone: `neutral`, unsent: false });
    expect(stateOf({ ...letting, heardAt: NOW - PHONE_SILENT_AFTER_MS - 1 })).toBe(`silent`);
    expect(stateOf({ ...letting, held: { ...held, management: `none`, enforcement: `basic` } })).toBe(`basic`);
});

test(`a phone with no rule switched on has nothing to hold, the organisation's counted`, () => {
    expect(stateOf({ config: config({ rules: [] }) })).toBe(`idle`);
    expect(stateOf({ config: config({ rules: [] }), organisation: phone().config.rules })).toBe(`held`);
});

test(`a service switched off on the phone holds nothing`, () => {
    expect(stateOf({ held: { ...held, watching: false } })).toBe(`off`);
});

test(`a change the phone has not taken is said while it can still take one`, () => {
    expect(holdingOf(phone({ revision: 4 }), NOW).unsent).toBe(true);
    expect(holdingOf(phone({ revision: 4, supported: false }), NOW).unsent).toBe(false);
});

test(`an app that cannot hold rules says where the one that can comes from`, () => {
    expect(holdingDetail(`unsupported`, true, false)).toContain(`Google Play`);
    expect(holdingDetail(`unsupported`, false, false)).toContain(`Update the Intentic app`);
    // Google Play's app may not name the app it does not carry.
    expect(holdingDetail(`unsupported`, true, true)).toBeUndefined();
});

it(`holds apps closed for a while with no rule written`, () => {
    const closed = { id: `c1`, apps: { only: [`com.discord`] }, from: NOW - 1000, until: NOW + 60_000, by: `agent` as const };
    const bare = { config: { ...phone().config, rules: [] }, organisation: [] };
    expect(stateOf(bare)).toBe(`idle`);
    expect(stateOf({ ...bare, closures: [closed] })).toBe(`held`);
    // One that is over holds nothing, whether or not the phone's record still has it.
    expect(stateOf({ ...bare, closures: [{ ...closed, until: NOW }] })).toBe(`idle`);
});
