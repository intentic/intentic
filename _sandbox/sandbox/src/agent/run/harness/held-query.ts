import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { MessageEnd, Reached } from "../held/held-position.js";
import type { HeldRun } from "../held/held-run.js";
import { endOf } from "../held/said-lines.js";
import type { AgentQuery, QueryFn } from "./claude-code-stream.js";

// The SDK's query over a CLI that outlives the daemon (run/held): its messages, each with where it ends in what the CLI said.

// An answer given without a request to the model. The stream may sit on one for seconds before it says whether that was
// the turn's answer (claude-code-stream.ts SWALLOW_WAIT_MS), so it is done with only once the message after it is.
const endingOf = (message: SDKMessage): MessageEnd => ({ at: endOf(message), satOn: message.type === "result" && message.subtype === "success" && message.num_turns === 0 });

/** `queryFn` with the end of each message the agent sends put into the turn's queue. */
export const followingHeld =
    (held: HeldRun, queryFn: QueryFn, reached: (mark: Reached) => void): QueryFn =>
    (args) => {
        const query = queryFn(args);
        return new Proxy<AgentQuery>(query, {
            get: (target, key) => {
                if (key === Symbol.asyncIterator) {
                    return () => held.follow(target[Symbol.asyncIterator](), endingOf, reached);
                }
                const value: unknown = Reflect.get(target, key, target);
                return typeof value === "function" ? (value as (...values: unknown[]) => unknown).bind(target) : value;
            },
        });
    };
