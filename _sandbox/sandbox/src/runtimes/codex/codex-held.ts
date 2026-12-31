import { createHash } from "node:crypto";
import { z } from "zod";
import type { HeldEngine, HeldLogs } from "../../agent/run/held/held-engine.js";
import { programNow } from "../../agent/run/held/program-now.js";
import { JSON_RPC, loggedIn, messagesIn, RequestLines } from "../../agent/run/held/request-lines.js";
import { messageIn, messagesWith } from "../../agent/run/held/said-lines.js";
import { opt } from "../../opt.js";
import { codexHooksConfig } from "./codex-hooks.js";
import { codexBinary } from "./codex-path.js";

// Codex as an agent that outlives the daemon (held-engine.ts): app-server's JSON-RPC lines. A new daemon opens the thread as
// the one before did, each request answered as that one's was, and sends the steers again: a steer Codex refused opens the
// thread's next turn, which only the client that held it back knows to start (turn/codex-steering.ts).

// A message that puts words to the model: a prompt or the thread's next turn, Codex's reviewer, a steer.
const STARTS: ReadonlySet<unknown> = new Set(["turn/start", "review/start"]);
const STEER = "turn/steer";

const SaidSchema = z.object({ params: z.object({ input: z.array(z.object({ type: z.string(), text: z.string().optional() })).catch([]) }) });
type Message = ReturnType<typeof messagesIn>[number];

const textsOf = (message: Message): string[] => (SaidSchema.safeParse(message).data?.params.input ?? []).flatMap(({ type, text }) => (type === "text" && text !== undefined ? [text] : []));

const RefusalSchema = z.object({ id: z.union([z.string(), z.number()]), error: z.object({ message: z.string() }) });

// The ids of the requests Codex refused.
const refusedIn = (output: Buffer): ReadonlySet<unknown> => new Set([...messagesWith(output, '"error":')].flatMap((message) => RefusalSchema.safeParse(message).data?.id ?? []));

/**
 * What was said into the turn, in order and each once. The thread's next turn carries the steers Codex refused, and what was
 * said after the first of them, which was never tried.
 */
const steersIn = (messages: readonly Message[], output: Buffer): string[] => {
    const steers: string[] = [];
    const heldBack: string[] = [];
    const refused = refusedIn(output);
    let started = false;
    for (const message of messages) {
        if (message["method"] === STEER) {
            const texts = textsOf(message);
            steers.push(...texts);
            heldBack.push(...(refused.has(message.id) ? texts : []));
        } else if (STARTS.has(message["method"])) {
            for (const text of started ? textsOf(message) : []) {
                const at = heldBack.indexOf(text);
                if (at === -1) {
                    steers.push(text);
                } else {
                    heldBack.splice(at, 1);
                }
            }
            started = true;
        }
    }
    return steers;
};

const isPrompt = (message: Message): boolean => STARTS.has(message["method"]);

// A retry of the past draws nothing, and one made while no daemon was there to answer waited for this one: counted again it
// could end a turn whose agent is well.
const RetrySchema = z.object({ method: z.literal("error"), params: z.object({ willRetry: z.literal(true) }) });

// The key its hooks carry (codex-hooks.ts), as the thread was opened with it.
const HookedSchema = z.object({
    params: z.object({ config: z.object({ "hooks.PreToolUse": z.tuple([z.object({ hooks: z.tuple([z.object({ input: z.object({ key: z.string() }) })]) })]).optional() }).optional() }),
});
const OPENS: ReadonlySet<unknown> = new Set(["thread/start", "thread/resume"]);

const hookKeyIn = (messages: readonly Message[]): string | undefined => {
    const opening = messages.find((message) => OPENS.has(message["method"]));
    return HookedSchema.safeParse(opening).data?.params.config?.["hooks.PreToolUse"]?.[0].hooks[0].input.key;
};

const TURN_STARTED = '"method":"turn/started"';
const TURN_COMPLETED = '"method":"turn/completed"';

const past = ({ input, output, ended }: HeldLogs): ReturnType<HeldEngine["past"]> => {
    const messages = messagesIn(input);
    if (!messages.some(isPrompt)) {
        return { not: "it had not been told its prompt yet" };
    }
    if (messages.some((message) => message["method"] === "turn/interrupt")) {
        return { not: "it was being stopped" };
    }
    if (ended && output.lastIndexOf(TURN_COMPLETED) <= output.lastIndexOf(TURN_STARTED)) {
        return { not: "it was gone before its turn was over" };
    }
    const steers = steersIn(messages, output);
    const logged = loggedIn(JSON_RPC, messages, isPrompt);
    return {
        steered: steers.length,
        again: steers,
        ...opt("hookKey", hookKeyIn(messages)),
        lines: (ports) => new RequestLines(JSON_RPC, logged, ports, (message) => RetrySchema.safeParse(message).success),
    };
};

// What the hooks of an agent already running say to the gate is the build's that started it, so it is named with Codex's own version.
const HOOKS = createHash("sha256").update(JSON.stringify(codexHooksConfig("", false))).digest("hex").slice(0, 8);

const says = (line: string, waiting: readonly string[]): number | undefined => {
    const message = messageIn(line) as Message | undefined;
    if (message === undefined || (message["method"] !== STEER && !isPrompt(message))) {
        return undefined;
    }
    return textsOf(message).reduce((said, text) => (waiting[said] === text ? said + 1 : said), 0);
};

export const CODEX_HELD: HeldEngine = {
    name: "Codex",
    relays: true,
    now: async () => {
        const program = await programNow(await codexBinary());
        return program === undefined ? undefined : `${program} hooks ${HOOKS}`;
    },
    says,
    answers: (line) => {
        const message = messageIn(line) as Message | undefined;
        return message !== undefined && JSON_RPC.ofClient(message)?.kind === "answers";
    },
    past,
};
