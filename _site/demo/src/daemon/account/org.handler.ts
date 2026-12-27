import type { OrgAsk, OrgPolicy, OrgPolicyState } from "@intentic/sandbox-contract/schemas/organisation";
import { orgPolicyAt } from "@intentic/sandbox-contract/schemas/organisation";
import type { Member } from "@intentic/sandbox-contract/schemas/members";
import { DEMO_USER } from "../../world/account";
import type { Doors } from "../doors";
import { pushRuntime } from "../runtimePush";

// The demo sandbox is a person's own: no organisation holds any section of its hub. `?org=member` gives it to one, read
// by somebody it holds: Models and Environment read-only, Secrets hidden, terminals the admins' alone, and an admin who
// allows an ask for an hour a few seconds after it is made. `?org=admin` reads the same sandbox as one of its admins, and
// `?org=unjoined` as its owner, who has not let those admins in yet. Kept per tab, as `?seal=` is.
const KEY = `intentic.demo.org`;
const asked = (): string | null => {
    const named = new URL(window.location.href).searchParams.get(`org`);
    if (named !== null) {
        window.sessionStorage.setItem(KEY, named);
    }
    return window.sessionStorage.getItem(KEY);
};
const read = asked();

const ANSWER_MS = 6_000;
const HOUR_MS = 3_600_000;

const policy: OrgPolicy = {
    orgId: `transport-office`,
    orgName: `Transport office`,
    version: 3,
    sections: { models: `locked`, environment: `locked`, secrets: `hidden` },
    terminal: `admins`,
    asks: [
        {
            id: `ask-environment`,
            section: `environment`,
            title: `Change environment`,
            by: DEMO_USER.email,
            at: new Date(Date.now() - 26 * HOUR_MS).toISOString(),
            answer: `declined`,
            answeredBy: `grace@acme.dev`,
            answeredAt: new Date(Date.now() - 25 * HOUR_MS).toISOString(),
            note: `Ask an agent for the tool you need, I answer those the same day`,
        },
    ],
    allowed: [],
};
let joined = read !== `unjoined`;

const state = (): OrgPolicyState =>
    read === `member` || read === `admin` || read === `unjoined`
        ? {
              bound: true,
              policy: structuredClone(orgPolicyAt(policy, Date.now())),
              receivedAt: new Date().toISOString(),
              admin: read !== `member`,
              joined,
          }
        : { bound: false };

// The people its admins are here, once they may open it: on the roster by being that (auth/members/).
export const orgAdminRows = (): Member[] => (state().bound && joined ? [{ org: policy.orgName, email: `grace@acme.dev`, tier: `maintainer` }] : []);

const allowForAnHour = (ask: OrgAsk): void => {
    const until = new Date(Date.now() + HOUR_MS).toISOString();
    Object.assign(ask, { answer: `hour`, answeredBy: `grace@acme.dev`, answeredAt: new Date().toISOString(), until });
    policy.allowed?.push({ section: ask.section, until });
    pushRuntime(`org-policy`);
};

export const orgDoors = {
    policy: state,
    ask: ({ section, why }) => {
        const ask: OrgAsk = { id: crypto.randomUUID(), section, title: `Change ${section}`, by: DEMO_USER.email, at: new Date().toISOString() };
        if (why !== undefined) {
            ask.why = why;
        }
        policy.asks?.unshift(ask);
        setTimeout(() => allowForAnHour(ask), ANSWER_MS);
        return state();
    },
    join: () => {
        joined = true;
        pushRuntime(`org-policy`);
        return state();
    },
} satisfies Doors<`org`>;
