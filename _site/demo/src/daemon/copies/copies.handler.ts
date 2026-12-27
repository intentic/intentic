import { refuse } from "@intentic/contract-serve";
import type { CopiesState, CopyGrant, CopyItem, CopyPlan } from "@intentic/sandbox-contract/schemas/sandbox-copies";
import { demoState } from "../../states";
import { rowAt } from "../../world/sandboxRegistry";
import type { Doors } from "../doors";
import { pushRuntime } from "../runtimePush";
import { ALIKE_ITEMS, childrenOf, LAPTOP_ITEMS, VAST_ITEMS } from "./copyItems";
import { beginCopy, copyJobs, retryCopy, standingDone, standingRun, stopCopy, undoCopy } from "./copyJobs";

// COPYING FROM ANOTHER OF THE ACCOUNT'S SANDBOXES (contracts/copies.contract.ts), for its page in the sandbox's settings.
// The three calls answer as the two daemons would, each at its own address: a plan arrives with nothing measured and its
// sizes come in over a few seconds, and what is copied is here afterwards, so the page read again offers what is left.
// `?copies=` stands it where a picture needs it (states.ts).

const at = demoState(`copies`);
const GB = 1024 ** 3;
const HOUR = 3_600_000;

if (at === `running` || at === `paused`) {
    copyJobs.push(standingRun(at === `paused`));
}
if (at === `done`) {
    copyJobs.push(standingDone());
}

const listed = (): readonly CopyItem[] => (at === `alike` ? ALIKE_ITEMS : at === `vast` ? VAST_ITEMS : LAPTOP_ITEMS);

let plan: CopyPlan | undefined;
let plans = 0;
let grants: CopyGrant[] =
    at === `granted`
        ? [{ id: `grant-laptop`, to: { sandboxId: `demo-laptop`, name: `ada-laptop` }, credentials: true, until: Date.now() + HOUR, copying: true }]
        : [];

// What a copy put here since: the same now, wherever the fixture says it was not.
const arrived = (): ReadonlySet<string> =>
    new Set(copyJobs.flatMap((job) => job.items.filter((item) => item.phase === `done`).map((item) => item.id)));
const asHere = (item: CopyItem, here: ReadonlySet<string>): CopyItem =>
    here.has(item.id) ? { ...item, state: `same`, recommended: false, here: undefined } : item;

// The sizes arrive over a few reads, the small ones first as the daemon's walk finds them.
const MEASURE_MS = 700;
const MEASURE_STEPS = 6;
const measure = (token: string, step: number): void => {
    if (plan === undefined || plan.token !== token) {
        return;
    }
    const here = arrived();
    const known = Math.ceil((listed().length * step) / MEASURE_STEPS);
    plan = {
        ...plan,
        items: listed().map((item, index) => asHere(index < known ? item : { ...item, bytes: undefined }, here)),
        measuring: step < MEASURE_STEPS,
    };
    pushRuntime(`copies`);
    if (step < MEASURE_STEPS && at !== `measuring`) {
        setTimeout(() => measure(token, step + 1), MEASURE_MS);
    }
};

const state = (): CopiesState => ({ ...(plan === undefined ? {} : { plan }), jobs: [...copyJobs], offers: [...grants] });

const jobOf = (id: string) => copyJobs.find((job) => job.id === id) ?? refuse(`That copy is no longer here.`, 404);

export const copiesDoors = {
    state: () => state(),
    request: () => ({ request: `demo-request` }),
    // Asked of the sandbox copied from, so its address says which one it is.
    offer: (_ask, { url }) => {
        if (at === `other-too-old`) {
            return refuse(`Not found`, 404);
        }
        if (at === `no-answer`) {
            return refuse(`The other sandbox does not answer. Open it once so it wakes up, then try again.`, 503);
        }
        const row = rowAt(url.origin);
        return { offer: JSON.stringify({ sandboxId: row?.id, name: row?.name ?? `ada-laptop` }), expiresAt: Date.now() + HOUR };
    },
    plan: ({ offer, from }) => {
        plans += 1;
        const now = Date.now();
        const here = arrived();
        plan = {
            token: `plan-${plans}`,
            from: from ?? (JSON.parse(offer) as CopyPlan[`from`]),
            items: listed().map((item) => asHere({ ...item, bytes: undefined }, here)),
            measuring: true,
            credentials: at !== `no-sign-ins`,
            freeBytes: at === `no-room` ? 6 * GB : 212 * GB,
            readAt: now,
            expiresAt: now + HOUR,
        };
        // Everything is measured before the first look in the states a picture is taken of.
        measure(plan.token, at === undefined || at === `measuring` ? 2 : MEASURE_STEPS);
        return plan;
    },
    children: ({ id }) => ({ items: childrenOf(id) }),
    start: ({ token, items }) => {
        if (plan === undefined || plan.token !== token) {
            return refuse(`What the other sandbox has was read again since. Look at the list once more, then copy.`, 409);
        }
        const known = new Map(
            [...listed(), ...[`Documents`, `Pictures`, `notes`].flatMap((path) => childrenOf(`files:${path}`))].map((item) => [item.id, item]),
        );
        return beginCopy(
            plan.from,
            items.flatMap((id) => {
                const item = known.get(id);
                return item === undefined ? [] : [item];
            }),
        );
    },
    retry: ({ job, items }) => retryCopy(jobOf(job), items),
    undo: ({ job, items }) => undoCopy(jobOf(job), items),
    cancel: ({ job }) => stopCopy(jobOf(job)),
    // The plan and every copy that ended; one under way goes on.
    dismiss: () => {
        plan = undefined;
        copyJobs.splice(0, copyJobs.length, ...copyJobs.filter((job) => job.phase === `running` || job.phase === `paused`));
        pushRuntime(`copies`);
        return { ok: true as const };
    },
    revoke: ({ offer }) => {
        grants = grants.filter((grant) => grant.id !== offer);
        pushRuntime(`copies`);
        return { ok: true as const };
    },
} satisfies Doors<`copies`>;
