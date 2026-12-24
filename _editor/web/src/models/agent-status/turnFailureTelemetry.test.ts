import { wayOutOf } from "../conversations/endings/wayOut";
import { createTurnFailureTelemetry, type FailureCard } from "./turnFailureTelemetry";

// The failure as the roster brings it, with the words a failure carries (which never leave the editor).
const attention = { plan: false, question: false, permission: false, capability: false, credential: false, conflict: false };
const broken: FailureCard = {
    id: `a1`,
    status: `error`,
    attention,
    failureCode: `workspace-broken`,
    failure: `The copy could not be set up. (bwrap: Can't make overlay mount on /proc/self/fd/6: Invalid argument)`,
    updatedAt: 1_000,
};
const wayOut = wayOutOf(broken)!;

const recorder = () => {
    const events: [string, unknown][] = [];
    return { events, telemetry: createTurnFailureTelemetry((event, properties) => events.push([event, properties])) };
};

it(`counts a failed turn once per agent, sandbox and failure, by its code and count only`, () => {
    const { events, telemetry } = recorder();
    telemetry.observe(broken, `box`);
    // The same failure with only what varies from attempt to attempt changed.
    telemetry.observe({ ...broken, updatedAt: 2_000, failure: broken.failure!.replace(`fd/6`, `fd/9`) }, `box`);
    telemetry.observe(broken, `another-box`);
    telemetry.observe({ ...broken, failureRepeats: 2 }, `box`);
    telemetry.observe({ ...broken, status: `ready` }, `box`);
    telemetry.observe({ ...broken, failureCode: undefined }, `box`);
    expect(events).toEqual([
        [`turn_failed`, { code: `workspace-broken`, repeats: 1 }],
        [`turn_failed`, { code: `workspace-broken`, repeats: 1 }],
        [`turn_failed`, { code: `workspace-broken`, repeats: 2 }],
        [`turn_failed`, { code: `uncoded`, repeats: 1 }],
    ]);
});

it(`says a way out shown once per failure, however many panes draw it`, () => {
    const { events, telemetry } = recorder();
    telemetry.shown(broken, `box`, wayOut);
    telemetry.shown({ ...broken, updatedAt: 5_000 }, `box`, wayOut);
    telemetry.shown({ ...broken, failureRepeats: 3 }, `box`, { ...wayOut, repeats: 3 });
    expect(events.map(([event]) => event)).toEqual([`way_out_shown`, `way_out_shown`]);
});

it(`answers a way out once, by how the conversation it led to settled in its own sandbox`, () => {
    const { events, telemetry } = recorder();
    const outcomes = () => events.filter(([event]) => event === `way_out_outcome`).map(([, properties]) => properties);
    const fork: FailureCard = { id: `fork`, status: `idle`, attention, updatedAt: 2_000 };
    telemetry.taken(`newConversation`, wayOut, { sandbox: `box`, id: `fork`, since: undefined });
    telemetry.observe(fork, `box`);
    telemetry.observe({ ...fork, status: `running` }, `box`);
    telemetry.observe({ ...fork, status: `landed` }, `another-box`);
    expect(outcomes()).toEqual([]);
    telemetry.observe({ ...fork, status: `ready`, updatedAt: 3_000 }, `box`);
    telemetry.observe({ ...fork, status: `ready`, updatedAt: 4_000 }, `box`);
    expect(outcomes()).toEqual([{ way: `newConversation`, ok: true }]);
    // Tried again on the same card: the latest way taken, answered by the card moving on, a refusal at the door included.
    telemetry.taken(`otherModel`, wayOut, { sandbox: `box`, id: `a1`, since: broken.updatedAt });
    telemetry.taken(`retry`, wayOut, { sandbox: `box`, id: `a1`, since: broken.updatedAt });
    telemetry.observe(broken, `box`);
    telemetry.observe({ ...broken, updatedAt: 1_500 }, `box`);
    expect(outcomes().slice(1)).toEqual([{ way: `retry`, ok: false }]);
});
