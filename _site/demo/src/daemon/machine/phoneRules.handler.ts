import { refuse } from "@intentic/contract-serve";
import { withinBounds } from "@intentic/sandbox-contract/policy/devices/phone-bounds";
import { agentsRunCommands } from "@intentic/sandbox-contract/schemas/access-profiles";
import type { PhoneRulesConfig, PhoneRulesState } from "@intentic/sandbox-contract/schemas/phone-rules";
import { demoProfiles, grants } from "../../fixture/access";
import { blankPhoneRules, phoneRulesAtStart, phoneSignals } from "../../fixture/phones/phoneRules";
import { demoSelf } from "../../floors";
import { DEMO_USER } from "../../world/account";
import type { Doors } from "../doors";
import { pushDomains } from "./machineKit";
import { phonesList } from "./peers";

// What each paired phone is held to, as live state: a save moves the revision and reaches the phone a moment later, time is
// given or asked for by who presses, and a phone asked to be managed says yes after a while, as somebody holding it would.

const held = new Map<string, PhoneRulesState>(phoneRulesAtStart().map((state) => [state.phone, state]));

const REACHES_AFTER_MS = 2_500;
const ANSWERED_AFTER_MS = 9_000;

// Whether the phone's user has agents here that run commands, over which no phone is managed: the daemon's own reading.
const runsCommands = (user: PhoneRulesConfig[`user`]): boolean => {
    const member = grants().find((each) => each.email === user);
    return member !== undefined && agentsRunCommands(member, demoProfiles);
};

const answered = ({ exposed: _was, ...state }: PhoneRulesState): PhoneRulesState =>
    state.config.managed && runsCommands(state.config.user) ? { ...state, exposed: true } : state;

// A phone paired since the page opened starts with no rules of its own.
const phones = (): PhoneRulesState[] => {
    for (const { id } of phonesList()) {
        if (!held.has(id)) {
            held.set(id, blankPhoneRules(id));
        }
    }
    const now = Date.now();
    return [...held.values()].map((state) => answered({ ...state, exceptions: state.exceptions.filter((given) => given.until > now), closures: state.closures.filter((each) => each.until > now) }));
};

const phone = (id: string): PhoneRulesState => phones().find((state) => state.phone === id) ?? refuse(`no phone by that id is yours`, 404);

const put = (state: PhoneRulesState): PhoneRulesState => {
    held.set(state.phone, state);
    pushDomains(`phones`);
    return answered(state);
};

const reaches = (id: string, change: (state: PhoneRulesState) => PhoneRulesState, after: number): void => {
    setTimeout(() => {
        const state = held.get(id);
        // A phone nobody has heard from in days hears of nothing here either.
        if (state?.heardAt !== undefined && Date.now() - state.heardAt < 3_600_000) {
            put(change(state));
        }
    }, after);
};

const given = (state: PhoneRulesState, rule: string, minutes: number, by: `manager` | `agent`, why?: string): PhoneRulesState => {
    const from = Date.now();
    const until = from + minutes * 60_000;
    return {
        ...state,
        givenToday: state.givenToday + (by === `agent` ? minutes : 0),
        exceptions: [
            ...state.exceptions.filter((each) => each.rule !== rule),
            { id: crypto.randomUUID(), rule, from, until, by, ...(why === undefined ? {} : { why }) },
        ],
    };
};

/** Why a phone's card cannot be removed, in the daemon's own words; undefined for one that can. */
export const phoneStaysFor = (id: string): string | undefined =>
    held.get(id)?.config.managed === true
        ? `"${id}" is managed from here, and without its card nobody could release it. Switch Managed off on the phone's page first, then remove it.`
        : undefined;

/** A manager's yes to a change an agent asked for: the rules its card showed, whole. */
export const replacePhoneRules = (id: string, rules: PhoneRulesConfig[`rules`]): void => {
    const state = phone(id);
    reaches(id, (now) => (now.held === undefined ? now : { ...now, held: { ...now.held, revision: now.revision } }), REACHES_AFTER_MS);
    put({ ...state, config: { ...state.config, rules }, revision: state.revision + 1 });
};

export const phoneRulesDoors = {
    list: () => ({ phones: phones() }),
    get: ({ id }) => phone(id),
    save: ({ id, revision, ...config }) => {
        const state = phone(id);
        if (revision !== undefined && revision !== state.revision) {
            return refuse(`this phone's rules changed since you opened them`, 409);
        }
        if (config.managed && runsCommands(config.user)) {
            return refuse(
                `${config.user}'s agents here run commands, and an agent that does can rewrite any rule. Take commands and scripts away first: on their access, or on that of the role their assistant wears.`,
                400,
            );
        }
        const next = state.revision + 1;
        const asks = config.managed && !state.config.managed;
        reaches(
            id,
            (now) =>
                now.held === undefined
                    ? now
                    : {
                          ...now,
                          heardAt: Date.now(),
                          held: {
                              ...now.held,
                              revision: now.revision,
                              management: !now.config.managed ? `none` : asks ? `pending` : now.held.management,
                          },
                      },
            REACHES_AFTER_MS,
        );
        if (asks) {
            reaches(
                id,
                (now) => (now.held === undefined || !now.config.managed ? now : { ...now, held: { ...now.held, management: `accepted` } }),
                ANSWERED_AFTER_MS,
            );
        }
        return put({ ...state, config, revision: next, asks: state.asks.filter((ask) => [...config.rules, ...state.closures].some((each) => each.id === ask.rule)) });
    },
    signals: ({ id, before, limit = 50 }) => {
        phone(id);
        const said = phoneSignals(id).filter((signal) => before === undefined || signal.at < before);
        const page = said.slice(0, limit);
        const last = page.at(-1);
        return said.length > page.length && last !== undefined ? { signals: page, next: last.at } : { signals: page };
    },
    time: ({ id, rule, minutes, why }) => {
        const state = phone(id);
        if (state.manages || withinBounds(state.config.agent, state.givenToday, minutes)) {
            const next = put(given(state, rule, minutes, state.manages ? `manager` : `agent`, why));
            return { outcome: `given` as const, until: next.exceptions.at(-1)?.until };
        }
        put({
            ...state,
            asks: [
                ...state.asks.filter((ask) => ask.rule !== rule),
                { id: crypto.randomUUID(), rule, minutes, at: Date.now(), by: DEMO_USER.email, ...(why === undefined ? {} : { why }) },
            ],
        });
        return { outcome: `asked` as const };
    },
    answer: ({ id, ask, answer, minutes }) => {
        const state = phone(id);
        const asked = state.asks.find((each) => each.id === ask) ?? refuse(`that request was already answered`, 404);
        const rest = { ...state, asks: state.asks.filter((each) => each.id !== ask) };
        return put(answer === `refuse` ? rest : given(rest, asked.rule, minutes ?? asked.minutes, `manager`, asked.why));
    },
    endTime: ({ id, exception }) => {
        const state = phone(id);
        return put({ ...state, exceptions: state.exceptions.filter((each) => each.id !== exception) });
    },
    close: ({ id, after = 0, minutes, ...closure }) => {
        const state = phone(id);
        const from = Date.now() + after * 60_000;
        return put({ ...state, revision: state.revision + 1, closures: [...state.closures, { ...closure, id: crypto.randomUUID(), from, until: from + minutes * 60_000, by: `manager` }] });
    },
    open: ({ id, closure }) => {
        const state = phone(id);
        return put({
            ...state,
            revision: state.revision + 1,
            closures: state.closures.filter((each) => each.id !== closure),
            asks: state.asks.filter((ask) => ask.rule !== closure),
        });
    },
    recovery: ({ id }) => {
        const state = phone(id);
        // Readable until the phone has let go: it may be away, and still managed.
        const managed = state.config.managed || state.held?.management === `accepted`;
        return managed && demoSelf().tier !== `guest` ? { code: `4182 0937` } : refuse(`this phone is not managed`, 409);
    },
} satisfies Doors<`phoneRules`>;
