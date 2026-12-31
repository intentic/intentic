import { z } from "zod";
import type { HeldEngine, HeldLines, HeldLogs, HeldPast, TakeoverPorts } from "../../agent/run/held/held-engine.js";
import type { HeldRun } from "../../agent/run/held/held-run.js";
import { programNow } from "../../agent/run/held/program-now.js";
import { JSON_RPC, loggedIn, messagesIn, RequestLines } from "../../agent/run/held/request-lines.js";
import { messageIn, messagesWith } from "../../agent/run/held/said-lines.js";
import { stageOf, type Verdict } from "./muse-asks.js";
import { museCli } from "./muse-cli.js";
import { readMuseEvent } from "./muse-wire.js";

// Muse Code as an agent that outlives the daemon (held-engine.ts): the Muse Session Protocol's JSON-RPC lines. A new daemon
// opens the session as the one before did, each request answered as that one's was. Three things of the protocol's own come
// on top. A command carries an id its answer repeats, so one made again is made under the id it had. What Muse asks is said
// in its stream and settled by a command, so what was settled is not asked again. And a steer it took is done with, while
// one it refused, or never answered, is the client's to deal with as it was.

type Message = ReturnType<typeof messagesIn>[number];

const START = "turn/start";
const STEER = "turn/steer";
const DECIDE = "approval/decide";
// The commands that settle a question Muse put to the person.
const SETTLES: ReadonlySet<unknown> = new Set(["userInput/answer", "userInput/cancel"]);

const InputSchema = z.object({ params: z.object({ input: z.array(z.object({ type: z.string(), text: z.string().optional() })) }) });
// The one text a prompt or a steer says (muse-agent.ts inputOf); its pictures are not said again.
const textOf = (message: Message): string | undefined => InputSchema.safeParse(message).data?.params.input.find(({ type }) => type === "text")?.text;

const CommandSchema = z.object({ params: z.object({ commandId: z.string() }) });
const commandIdOf = (message: Message): string | undefined => CommandSchema.safeParse(message).data?.params.commandId;

const DecisionSchema = z.object({
    params: z.object({ approvalId: z.string(), choiceId: z.string(), requirementId: z.object({ approvalId: z.string(), sourceIndex: z.number() }), feedback: z.string().optional() }),
});
const SettlingSchema = z.object({ params: z.object({ userInputId: z.string() }) });
const ResolvedSchema = z.object({ method: z.literal("approval/resolved"), params: z.object({ approvalId: z.string() }) });

const RefusalSchema = z.object({ id: z.union([z.string(), z.number()]), error: z.object({ code: z.number() }) });
const AcceptedSchema = z.object({ id: z.union([z.string(), z.number()]), result: z.object({ commandId: z.string() }) });

/** What Muse answered to the commands of the log: a refusal by the request's id, an acceptance by the command's. */
interface Answers {
    readonly refused: ReadonlySet<unknown>;
    readonly accepted: ReadonlySet<string>;
}

const answersIn = (output: Buffer): Answers => ({
    refused: new Set([...messagesWith(output, '"error":')].flatMap((message) => RefusalSchema.safeParse(message).data?.id ?? [])),
    accepted: new Set([...messagesWith(output, '"commandId":')].flatMap((message) => AcceptedSchema.safeParse(message).data?.result.commandId ?? [])),
});

/** What was settled of what Muse asked, which nobody is to be asked again. */
interface Settled {
    readonly approvals: ReadonlySet<string>;
    readonly stages: ReadonlySet<string>;
    readonly questions: ReadonlySet<string>;
    readonly verdicts: ReadonlyMap<string, Verdict>;
}

// Muse says which way each choice goes as it offers them, and the log which was picked.
const offeredIn = (output: Buffer): ReadonlyMap<string, string> =>
    new Map(
        [...messagesWith(output, '"availableChoices":')].flatMap((message) => {
            // SAFETY: a line of the log that names a method is a notification or a request; anything else reads as no event.
            const event = readMuseEvent(message as { readonly method: string });
            return event?.method === "approval/requested" || event?.method === "approval/updated"
                ? event.params.availableChoices.map(({ choiceId, decision }) => [`${event.params.approvalId} ${choiceId}`, decision] as const)
                : [];
        }),
    );

const settledIn = (messages: readonly Message[], output: Buffer, { refused }: Answers): Settled => {
    const offered = offeredIn(output);
    const stages = new Set<string>();
    const verdicts = new Map<string, Verdict>();
    const questions = new Set([...messagesWith(output, '"method":"userInput/settled"')].flatMap((message) => SettlingSchema.safeParse(message).data?.params.userInputId ?? []));
    for (const message of messages) {
        if (refused.has(message.id)) {
            continue;
        }
        const decision = message["method"] === DECIDE ? DecisionSchema.safeParse(message).data?.params : undefined;
        if (decision !== undefined) {
            stages.add(stageOf(decision.requirementId));
            // One that does not read as a yes is a no.
            verdicts.set(decision.approvalId, offered.get(`${decision.approvalId} ${decision.choiceId}`) === "approved" ? { allow: true } : { allow: false, reason: decision.feedback ?? "" });
        }
        const question = SETTLES.has(message["method"]) ? SettlingSchema.safeParse(message).data?.params.userInputId : undefined;
        if (question !== undefined) {
            questions.add(question);
        }
    }
    const approvals = new Set([...messagesWith(output, '"method":"approval/resolved"')].flatMap((message) => ResolvedSchema.safeParse(message).data?.params.approvalId ?? []));
    return { approvals, stages, questions, verdicts };
};

/** What was said into the turn: how much of it Muse was told, and what of that is still the client's to see through. */
interface Steers {
    readonly told: number;
    readonly open: readonly string[];
    /** Whether every prompt after the first says what steers refused before it had said, and nothing else. */
    readonly explained: boolean;
}

const steersIn = (messages: readonly Message[], { refused, accepted }: Answers): Steers => {
    const told = new Set<string>();
    const open: string[] = [];
    const heldBack: string[] = [];
    let started = false;
    let explained = true;
    for (const message of messages) {
        const text = textOf(message) ?? "";
        const command = commandIdOf(message);
        if (message["method"] === START && command !== undefined) {
            explained &&= !started || heldBack.splice(0).join("\n\n") === text;
            started = true;
        } else if (message["method"] === STEER && command !== undefined && !told.has(command)) {
            told.add(command);
            if (!accepted.has(command)) {
                open.push(text);
                heldBack.push(...(refused.has(message.id) ? [text] : []));
            }
        }
    }
    return { told: told.size, open, explained };
};

/** What the logs of a Muse say, for the client that goes on with it (muse-host.ts, muse-agent.ts). */
export class MusePast implements HeldPast {
    readonly steered: number;
    readonly again: readonly string[];
    /** What each approval was answered at its first stage, which its later ones are answered by. */
    readonly verdicts: ReadonlyMap<string, Verdict>;
    /** The stages that have their answer (muse-asks.ts stageOf). */
    readonly decided: ReadonlySet<string>;
    private readonly made: readonly Message[];

    constructor(
        messages: readonly Message[],
        accepted: ReadonlySet<string>,
        steers: Steers,
        private readonly settled: Settled,
    ) {
        this.steered = steers.told;
        this.again = steers.open;
        this.verdicts = settled.verdicts;
        this.decided = settled.stages;
        // What this daemon's client does not do again: nobody asks it what was settled, nor tells it a steer Muse took.
        this.made = messages.filter((message) => {
            const { method } = message;
            return method !== DECIDE && !SETTLES.has(method) && !(method === STEER && accepted.has(commandIdOf(message) ?? ""));
        });
    }

    /** The id a command was made under, for each made again: by its method, in order; undefined for one that is new. */
    commandIds(): (method: string) => string | undefined {
        const ids = new Map<unknown, Set<string>>();
        for (const message of this.made) {
            const id = commandIdOf(message);
            if (id !== undefined) {
                // One Muse was too busy for is the same command, asked twice.
                ids.set(message["method"], (ids.get(message["method"]) ?? new Set()).add(id));
            }
        }
        return (method) => {
            const [next] = ids.get(method) ?? [];
            if (next !== undefined) {
                ids.get(method)?.delete(next);
            }
            return next;
        };
    }

    lines(ports: TakeoverPorts): HeldLines {
        return new RequestLines(JSON_RPC, loggedIn(JSON_RPC, this.made, isPrompt), ports, (message) => this.isSettled(message));
    }

    private isSettled(message: Message): boolean {
        const { method } = message;
        if (typeof method !== "string" || (!method.startsWith("approval/") && !method.startsWith("userInput/"))) {
            return false;
        }
        const event = readMuseEvent({ ...message, method });
        if (event?.method === "approval/requested" || event?.method === "approval/updated") {
            return this.settled.approvals.has(event.params.approvalId) || this.settled.stages.has(stageOf(event.params.currentRequirementId));
        }
        return event?.method === "userInput/requested" && this.settled.questions.has(event.params.userInputId);
    }
}

/** What the logs said, for a turn whose Muse an earlier daemon started; undefined for one this daemon starts. */
export const pastOf = (held: HeldRun | undefined): MusePast | undefined => {
    const past = held?.takeover?.past;
    return past instanceof MusePast ? past : undefined;
};

const isPrompt = (message: Message): boolean => message["method"] === START;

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
    const answers = answersIn(output);
    const steers = steersIn(messages, answers);
    if (!steers.explained) {
        // Its first turn's end put a plan to a person or ran the repositories' checks, and neither log says what came of it.
        return { not: "it was past its first prompt" };
    }
    return new MusePast(messages, answers.accepted, steers, settledIn(messages, output, answers));
};

// How many of the messages `waiting` a prompt says: one that follows a turn carries each that turn did not take, a
// paragraph of its own.
const carried = (prompt: string, waiting: readonly string[]): number => {
    for (let count = waiting.length; count > 0; count -= 1) {
        if (`\n\n${prompt}\n\n`.includes(`\n\n${waiting.slice(0, count).join("\n\n")}\n\n`)) {
            return count;
        }
    }
    return 0;
};

const says = (line: string, waiting: readonly string[]): number | undefined => {
    const message = messageIn(line) as Message | undefined;
    if (message?.["method"] === STEER) {
        return textOf(message) === waiting[0] ? 1 : 0;
    }
    return message !== undefined && isPrompt(message) ? carried(textOf(message) ?? "", waiting) : undefined;
};

export const MUSE_HELD: HeldEngine = {
    name: "Muse Code",
    relays: true,
    now: async () => programNow(await museCli()),
    says,
    past,
};
