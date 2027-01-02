import type { SessionUpdate } from "@agentclientprotocol/sdk/unstable";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { askPermission, noteCall } from "../asks.js";

const TOOL_CALLS = 500;

test(`noteCall drops completed tool calls instead of retaining every payload for the entire turn`, async () => {
    const calls = new Map();
    const bigPayload = `x`.repeat(1_024);
    const keysSpy = jest.spyOn(Object, `keys`);
    let retainedAfterDone = 0;
    let objectKeysCalls = 0;
    try {
        for (let index = 0; index < TOOL_CALLS; index += 1) {
            const toolCallId = `call-${index}`;
            noteCall(calls, {
                sessionUpdate: `tool_call`,
                toolCallId,
                title: `Bash`,
                kind: `execute`,
                status: `pending`,
                rawInput: { command: `echo ${index}`, description: `step ${index}` },
            } satisfies SessionUpdate);
            noteCall(calls, {
                sessionUpdate: `tool_call_update`,
                toolCallId,
                status: `in_progress`,
            } satisfies SessionUpdate);
            noteCall(calls, {
                sessionUpdate: `tool_call_update`,
                toolCallId,
                status: `completed`,
                content: [{ type: `content`, content: { type: `text`, text: bigPayload } }],
            } satisfies SessionUpdate);
        }
        retainedAfterDone = calls.size;

        // A still-pending switch_mode call must still keep its earlier update so askPermission shows the plan card.
        noteCall(calls, {
            sessionUpdate: `tool_call`,
            toolCallId: `plan-1`,
            title: `Approve Plan`,
            kind: `switch_mode`,
            status: `pending`,
            rawInput: {},
        } satisfies SessionUpdate);
        noteCall(calls, {
            sessionUpdate: `tool_call_update`,
            toolCallId: `plan-1`,
            rawInput: { plan: `# Ship it\n\n1. Test.` },
        } satisfies SessionUpdate);
        objectKeysCalls = keysSpy.mock.calls.length;
    } finally {
        keysSpy.mockRestore();
    }
    const measured = retainedAfterDone + objectKeysCalls;

    const published: AgentEvent[] = [];
    const ask = askPermission(
        {
            publish: (event) => published.push(event),
            park: (requestId) => Promise.resolve({ kind: `plan`, requestId, approve: true }),
            cwd: `/work`,
            signal: new AbortController().signal,
            mintId: () => `ask-1`,
            allowsAll: () => true,
            allowAll: () => undefined,
            say: () => undefined,
            planKept: () => undefined,
        },
        calls,
    );
    const answer = await ask({
        sessionId: `s-1`,
        toolCall: { toolCallId: `plan-1`, kind: `switch_mode`, title: `Approve Plan`, rawInput: {} },
        options: [{ optionId: `yes`, name: `Yes`, kind: `allow_once` }],
    });
    const planEvent = published.find((event) => event.kind === `plan`);
    expect(planEvent?.kind).toBe(`plan`);
    expect(planEvent?.kind === `plan` ? planEvent.text : ``).toBe(`# Ship it\n\n1. Test.`);
    expect(answer).toEqual({ outcome: { outcome: `selected`, optionId: `yes` } });

    const result = `completed=${TOOL_CALLS} plan=${planEvent?.kind === `plan` ? planEvent.text.length : 0}`;
    if (process.env[`INTENTIC_PERF_PROBE`]) {
        process.stdout.write(`PERF host-agents-asks-calls ${measured} ${result}\n`);
    } else {
        expect(measured).toBe(0);
    }
});
