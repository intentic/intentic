import type { AdminAttentionItem } from "@intentic/api-contract";
import type { PrismaClient } from "@intentic/prisma";
import { utcDayOf } from "@intentic/sandbox-contract/time/zone";
import type { OperatorFault } from "../admin/operator-problems.js";
import { DAY_MS, HOUR_MS, MINUTE_MS } from "../durations.js";
import { people, tally } from "./people-words.js";

/* WHERE EVERY NEW PERSON STOPPED (2027-01-01). Most people who leave never meet a failure: of the 50 who signed in over the
 * last eleven days of 2026, 40 never sent a message and 28 of those left no sign of trouble anywhere. Nothing failed, so
 * nothing was reported. What the platform does hold is when each step was taken, so each step has a deadline, and a person
 * past it has stopped there, whether or not anything broke and whatever their browser lets us see.
 *
 * A step is told of when it stops many of those who reach it. A hosted machine that never came up is ours alone, so one
 * person is enough, and urgent. */

// The steps to a first finished turn, in order, by what the person had not got to.
export const STEPS = [`sandbox`, `command`, `connect`, `use`, `model`, `message`, `result`] as const;
export type Step = (typeof STEPS)[number];

const DEADLINE_MS: Record<Step, number> = {
    sandbox: 30 * MINUTE_MS,
    command: 30 * MINUTE_MS,
    connect: 30 * MINUTE_MS,
    use: HOUR_MS,
    model: 30 * MINUTE_MS,
    message: 30 * MINUTE_MS,
    // A first task can run long, and a question it asks waits for the person.
    result: HOUR_MS,
};
// A hosted machine starts in about a minute.
const HOSTED_CONNECT_MS = 15 * MINUTE_MS;

interface JourneySandbox {
    readonly createdAt: Date;
    readonly setupCodeClaimedAt: Date | null;
    readonly firstAnnouncedAt: Date | null;
    readonly lastSeenAt: Date | null;
    readonly saysSteps: boolean;
    readonly firstModelAt: Date | null;
    readonly firstMessageAt: Date | null;
    readonly firstTurnAt: Date | null;
    readonly hosted: boolean;
}
export interface JourneyAccount {
    readonly email: string;
    readonly createdAt: Date;
    readonly sandboxes: readonly JourneySandbox[];
    // Had a sandbox and has none now: deleted, or a hosted one given back.
    readonly gaveUp: boolean;
}

// Where somebody is: what they have not got to yet, since when, and whether on a machine Intentic hosts.
interface Place {
    readonly step: Step | `done`;
    readonly since: Date;
    readonly hosted: boolean;
}

const placeOf = ({ hosted, ...sandbox }: JourneySandbox): Place => {
    if (sandbox.firstTurnAt !== null) {
        return { step: `done`, since: sandbox.firstTurnAt, hosted };
    }
    const connectedAt = sandbox.firstAnnouncedAt ?? sandbox.lastSeenAt;
    if (connectedAt === null) {
        return { step: hosted || sandbox.setupCodeClaimedAt !== null ? `connect` : `command`, since: sandbox.setupCodeClaimedAt ?? sandbox.createdAt, hosted };
    }
    if (sandbox.firstMessageAt !== null) {
        return { step: `result`, since: sandbox.firstMessageAt, hosted };
    }
    if (sandbox.firstModelAt !== null) {
        return { step: `message`, since: sandbox.firstModelAt, hosted };
    }
    // A daemon from before it recorded these steps says only that it is up.
    return { step: sandbox.saysSteps ? `model` : `use`, since: connectedAt, hosted };
};

const ORDER: readonly Place["step"][] = [...STEPS, `done`];
const furthest = (places: readonly Place[]): Place | undefined => places.toSorted((a, b) => ORDER.indexOf(b.step) - ORDER.indexOf(a.step))[0];

export interface Stop {
    readonly email: string;
    readonly step: Step;
    readonly since: Date;
    readonly hosted: boolean;
    readonly gaveUp: boolean;
}

/** Everybody who stopped, and how many reached each step: those who stopped there or got further, whatever became of them. */
export interface Journeys {
    readonly stops: readonly Stop[];
    readonly reached: { readonly [K in Step]: number };
    readonly accounts: number;
}

/** Where each of `accounts` stands at `now`. One still inside a deadline is on the way: counted as having reached its step, not as stopped. */
export const journeysOf = (accounts: readonly JourneyAccount[], now: number): Journeys => {
    const stops: Stop[] = [];
    const reached = Object.fromEntries(STEPS.map((step) => [step, 0])) as Record<Step, number>;
    for (const { email, createdAt, sandboxes, gaveUp } of accounts) {
        const { step, since, hosted } = furthest(sandboxes.map(placeOf)) ?? { step: `sandbox`, since: createdAt, hosted: false };
        // A hosted machine's setup runs no command.
        for (const passed of STEPS.filter((each) => ORDER.indexOf(each) <= ORDER.indexOf(step) && !(each === `command` && hosted))) {
            reached[passed] += 1;
        }
        if (step !== `done` && now - since.getTime() > (step === `connect` && hosted ? HOSTED_CONNECT_MS : DEADLINE_MS[step])) {
            stops.push({ email, step, since, hosted, gaveUp });
        }
    }
    return { stops, reached, accounts: accounts.length };
};

/**
 * Everybody who signed up after `since`, for the clock. Left out: the team's own accounts, and people who came for somebody
 * else's sandbox, who have no journey of their own.
 */
export const journeyAccounts = async (prisma: PrismaClient, internal: (email: string) => boolean, since: Date): Promise<JourneyAccount[]> => {
    const users = await prisma.user.findMany({
        where: { createdAt: { gt: since } },
        select: {
            email: true,
            createdAt: true,
            sandboxes: {
                select: {
                    createdAt: true,
                    setupCodeClaimedAt: true,
                    firstAnnouncedAt: true,
                    lastSeenAt: true,
                    saysSteps: true,
                    firstModelAt: true,
                    firstMessageAt: true,
                    firstTurnAt: true,
                    hosted: { select: { id: true } },
                },
            },
            sandboxTrash: { select: { id: true } },
            hostedProvisions: { select: { id: true } },
        },
    });
    const own = users.filter((user) => !internal(user.email));
    const without = own.filter((user) => user.sandboxes.length === 0).map((user) => user.email);
    const guests = new Set((await prisma.sandboxMember.findMany({ where: { email: { in: without } }, select: { email: true } })).map((row) => row.email));
    return own
        .filter((user) => !guests.has(user.email))
        .map(({ email, createdAt, sandboxes, sandboxTrash, hostedProvisions }) => ({
            email,
            createdAt,
            // A hosted machine given back leaves the record of having been asked for, and no setup command ever ran there.
            sandboxes: sandboxes.map(({ hosted, ...sandbox }) => ({ ...sandbox, hosted: hosted !== null || (hostedProvisions.length > 0 && sandbox.setupCodeClaimedAt === null) })),
            gaveUp: sandboxes.length === 0 && (sandboxTrash.length > 0 || hostedProvisions.length > 0),
        }));
};

// The week the Inbox is told of, and how long ago the admin panel's own list goes back to.
export const TOLD_MS = 7 * DAY_MS;
export const LISTED_MS = 30 * DAY_MS;
// A step is told of once it stops this many people, and this share of those who reached it.
const MANY = 3;
const SHARE = 0.25;
const HOSTED_STANDS_MS = DAY_MS;

const BEFORE: Record<Step, string> = {
    sandbox: `making a sandbox`,
    command: `running the setup command`,
    connect: `their sandbox connected`,
    use: `getting anything done in a sandbox that was up`,
    model: `connecting a model`,
    message: `sending a first message`,
    result: `a first message was answered to the end`,
};

// The same in the two or three words a list has room for.
const UNDONE: Record<Step, string> = {
    sandbox: `no sandbox made`,
    command: `setup never run`,
    connect: `sandbox never connected`,
    use: `nothing done in the sandbox`,
    model: `no model connected`,
    message: `no first message`,
    result: `first message unanswered`,
};

// Nobody but us could have brought it up.
const hostedDown = (stop: Stop): boolean => stop.step === `connect` && stop.hosted;

/** The steps that stop people, as anybody may read them: how many, and none of who. */
export const journeyFaults = ({ stops, reached, accounts }: Journeys, now: number): OperatorFault[] => {
    const unstarted = stops.filter((stop) => hostedDown(stop) && now - stop.since.getTime() < HOSTED_STANDS_MS);
    const steps = STEPS.flatMap((step): OperatorFault[] => {
        const here = stops.filter((stop) => stop.step === step);
        if (here.length < MANY || here.length < SHARE * reached[step]) {
            return [];
        }
        const gaveUp = here.filter((stop) => stop.gaveUp).length;
        return [
            {
                key: step,
                severity: `warning`,
                title: `${here.length} of ${reached[step]} new people stopped before ${BEFORE[step]}`,
                subject: `New people`,
                state: `${here.length} of ${reached[step]} stopped, ${UNDONE[step]}`,
                detail: `Of the ${accounts} who signed up in the last 7 days, ${reached[step]} got this far.${gaveUp === 0 ? `` : ` ${people(gaveUp)} had a sandbox and deleted it.`} Who they are is in the Platform admin panel.`,
            },
        ];
    });
    return unstarted.length === 0
        ? steps
        : [
              {
                  key: `hosted-unstarted`,
                  severity: `danger`,
                  title: `${people(unstarted.length)} got a hosted sandbox that never came up`,
                  subject: `Hosted sandboxes`,
                  state: `${unstarted.length} never came up`,
                  detail: `It had not connected ${HOSTED_CONNECT_MS / MINUTE_MS} minutes after it was made. Who it was is in the Platform admin panel.`,
              },
              ...steps,
          ];
};

/** Everybody who stopped, step by step, for the admin panel, which may say who. */
export const journeyAttention = ({ stops, reached }: Journeys): AdminAttentionItem[] =>
    STEPS.flatMap((step): AdminAttentionItem[] => {
        const here = stops.filter((stop) => stop.step === step).toSorted((a, b) => b.since.getTime() - a.since.getTime());
        return here.length === 0
            ? []
            : [
                  {
                      kind: `people-stopped`,
                      severity: here.some(hostedDown) ? `danger` : `warning`,
                      title: `${here.length} of ${reached[step]} new people stopped before ${BEFORE[step]}`,
                      detail: tally(
                          here.map((stop) => `${stop.email} ${utcDayOf(stop.since.getTime())}${stop.gaveUp ? `, deleted it` : ``}`),
                          100,
                      ),
                      at: here[0]!.since.toISOString(),
                  },
              ];
    });
