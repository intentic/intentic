import type { RequestPermissionRequest, RequestPermissionResponse } from "@agentclientprotocol/sdk/unstable";
import { allowedBy } from "@intentic/acp-events/answers";
import { z } from "zod";
import type { HeldEngine, HeldLines, HeldLogs, HeldPast, TakeoverPorts } from "../../agent/run/held/held-engine.js";
import type { HeldRun } from "../../agent/run/held/held-run.js";
import { programNow } from "../../agent/run/held/program-now.js";
import { JSON_RPC, loggedIn, messagesIn, RequestLines } from "../../agent/run/held/request-lines.js";
import { messageIn, messagesWith } from "../../agent/run/held/said-lines.js";
import { resolveOnPath } from "../../image/on-path.js";
import { opt } from "../../opt.js";
import type { Services } from "../../composition.js";
import { rebuilt } from "../../seams/rebuilt-parts.js";
import { type AdmittedPrograms, permissionCommand } from "./acp-permissions.js";
import type { AcpLaunch } from "./acp-spawn.js";
import { terminalProgram } from "./acp-terminal.js";

// AN AGENT CLIENT PROTOCOL AGENT THAT OUTLIVES THE DAEMON (held-engine.ts): JSON-RPC lines, a new daemon opening the session
// as the one before did, each request answered as that one's was.
//
// A HELD TURN HAS A PROCESS OF ITS OWN, where the turns the daemon runs itself share one warm process per agent
// (acp-connection.ts). A process shared by several conversations could be held as well, and was not, though an agent weighs
// over 100 MB (Grok Build 118 MB, Devin 155 MB):
// - What a daemon goes on with is played from its first byte. A process's log would be days of every conversation on it, in
//   one of their folders, and past 256 MB no daemon could go on with any of them; a turn's is that turn, where it is private.
// - An agent that cannot be gone on with is ended. In a process of its own that is certain; in a shared one a turn is only
//   ever told to stop (session/cancel is a notice), and ending the process ends the others.
// - What one conversation's turn was allowed, and the terminals it has, cannot be taken for another's.
// - Every other agent of a conversation's own is held this way, so nothing of holding is particular to this one.
// It costs that memory for each turn at work, though none between turns, where the warm process would have stayed for its
// fifteen minutes, and a start and a session/load as a turn begins. An agent that cannot load a session keeps the shared
// process, since the next turn's would not have it (`sharesItsProcess`).

type Message = ReturnType<typeof messagesIn>[number];
type RequestId = string | number;

// What this build notes of a turn and reads back; one a later build reads otherwise is under another number.
const NOTES = "acp notes 1";

const isPrompt = (message: Message): boolean => message["method"] === "session/prompt";

const ProgramSchema = z.object({ args: z.array(z.string()), version: z.string() });
type Program = z.infer<typeof ProgramSchema>;
const ProgramNoteSchema = z.object({ program: ProgramSchema });

const RequestIdSchema = z.union([z.string(), z.number()]);
// `call` is the agent's request it runs for.
const TerminalSchema = z.object({ id: z.string(), call: RequestIdSchema.nullable(), limit: z.number().optional() });
const TerminalNoteSchema = z.object({ terminal: TerminalSchema });

/** The program `launch` starts, less where it lies: the same version from another place is the same program. */
const programOf = async ({ argv: [bin = "", ...args] }: AcpLaunch): Promise<Program> => ({
    args,
    version: (await programNow(bin.includes("/") ? bin : await resolveOnPath(bin))) ?? bin,
});

/** Keeps which program the turn's agent is, before it is told anything. */
export const noteProgram = async (held: HeldRun, launch: AcpLaunch): Promise<void> => held.note({ program: await programOf(launch) } satisfies z.infer<typeof ProgramNoteSchema>);

/** Keeps that a command is about to run, for the request the agent made of it under `call`: before it does, so no daemon runs it again. */
export const noteTerminal = (held: HeldRun, terminal: z.infer<typeof TerminalSchema>): Promise<void> => held.note({ terminal } satisfies z.infer<typeof TerminalNoteSchema>);

/** A terminal the agent had as its daemon went. */
export interface NotedTerminal extends z.infer<typeof TerminalSchema> {
    // The agent gave it back, or asked for its command to be ended.
    readonly released: boolean;
    readonly killed: boolean;
}

const TerminalAskSchema = z.object({ params: z.object({ terminalId: z.string() }) });
const CreateSchema = z.object({ params: z.object({ command: z.string(), args: z.array(z.string()).nullish(), cwd: z.string().nullish() }) });

/** What the agent asked of the daemon, and its answer; none while it waits for one. */
interface Asked {
    readonly message: Message;
    readonly id: RequestId;
    readonly answer: Message | undefined;
}

// A line without an id is none of these: most of what an agent says are updates, which are not read here.
const askedIn = (output: Buffer, input: readonly Message[]): readonly Asked[] => {
    const answers = new Map(input.flatMap((message) => (message["method"] === undefined ? [[message.id, message] as const] : [])));
    return [...messagesWith(output, '"id"')].flatMap((said) => {
        const message = said as Message;
        const id = RequestIdSchema.safeParse(message.id);
        return typeof message["method"] === "string" && id.success ? [{ message, id: id.data, answer: answers.get(id.data) }] : [];
    });
};

const ASKS_PERMISSION = "session/request_permission";
const CREATES_TERMINAL = "terminal/create";

type AskedCommand = NonNullable<ReturnType<typeof permissionCommand>>;

const PermissionSchema = z.object({ params: z.looseObject({ options: z.array(z.looseObject({ optionId: z.string(), kind: z.string() })), toolCall: z.looseObject({}) }) });
const AnswerSchema = z.object({ outcome: z.looseObject({ outcome: z.string() }) });

const allowedIn = ({ message, answer: given }: Asked): AskedCommand | undefined => {
    const request = PermissionSchema.safeParse(message);
    const answer = AnswerSchema.safeParse(given?.["result"]);
    if (!request.success || !answer.success) {
        return undefined;
    }
    // SAFETY: the message is the agent's request as it came, with the fields these two read checked above.
    const asked = request.data.params as unknown as RequestPermissionRequest;
    // SAFETY: the answer is one a daemon of ours gave, which is no other shape.
    return allowedBy(asked, answer.data as unknown as RequestPermissionResponse) ? permissionCommand(asked) : undefined;
};

/** What the logs of an agent say, for the connection and the turn that go on with it (acp-held-connection.ts, acp-agent.ts). */
export class AcpPast implements HeldPast {
    // Nothing is said into a turn over the protocol.
    readonly steered = 0;
    /** The terminals its commands run in, in the order it asked for them. */
    readonly terminals: readonly NotedTerminal[];
    private readonly asked: readonly Asked[];
    private isAdmitted = false;

    constructor(
        readonly program: Program,
        private readonly input: readonly Message[],
        output: Buffer,
        notes: readonly unknown[],
        private readonly ended: boolean,
    ) {
        this.asked = askedIn(output, input);
        const given = (method: string): ReadonlySet<string> =>
            new Set(this.asked.flatMap(({ message, answer }) => (message["method"] === method && answer !== undefined ? [TerminalAskSchema.safeParse(message).data?.params.terminalId ?? ""] : [])));
        const [released, killed] = [given("terminal/release"), given("terminal/kill")];
        this.terminals = notes.flatMap((note) => {
            const noted = TerminalNoteSchema.safeParse(note).data?.terminal;
            return noted === undefined ? [] : [{ ...noted, released: released.has(noted.id), killed: killed.has(noted.id) }];
        });
    }

    /**
     * Has `admitted` hold what it held: each command a permission let through, less those the agent asked to have run since.
     * Once: a daemon goes on with a turn in its first phase alone, and what the ones after it let through is their own.
     */
    admit(admitted: AdmittedPrograms): void {
        if (this.isAdmitted) {
            return;
        }
        this.isAdmitted = true;
        const begun = new Set<unknown>(this.terminals.map(({ call }) => call));
        for (const one of this.asked) {
            const allowed = one.message["method"] === ASKS_PERMISSION ? allowedIn(one) : undefined;
            const create = one.message["method"] === CREATES_TERMINAL && (one.answer !== undefined || begun.has(one.id)) ? CreateSchema.safeParse(one.message).data?.params : undefined;
            if (allowed !== undefined) {
                admitted.add(allowed.program, allowed.folder);
            } else if (create !== undefined) {
                admitted.take(terminalProgram({ command: create.command, args: create.args ?? [] }), create.cwd);
            }
        }
    }

    lines(ports: TakeoverPorts): HeldLines {
        // Nobody is there to answer what an agent asked that has ended.
        return new RequestLines(JSON_RPC, loggedIn(JSON_RPC, this.input, isPrompt), ports, (message) => this.ended && JSON_RPC.ofAgent(message)?.kind === "asks");
    }
}

/** What the logs said, for a turn whose agent an earlier daemon started; undefined for one this daemon starts. */
export const pastOf = (held: HeldRun | undefined): AcpPast | undefined => {
    const past = held?.takeover?.past;
    return past instanceof AcpPast ? past : undefined;
};

/** Why this daemon cannot go on with the agent of `past`, which `launch` would start now: what is said to it is in its program's words. */
export const movedSince = async ({ program }: AcpPast, launch: AcpLaunch): Promise<string | undefined> => {
    const now = await programOf(launch);
    if (now.version !== program.version) {
        return "its program moved to another version meanwhile";
    }
    return JSON.stringify(now.args) === JSON.stringify(program.args) ? undefined : "its command was changed meanwhile";
};

const past = ({ input, output, notes, ended }: HeldLogs): ReturnType<HeldEngine["past"]> => {
    const messages = messagesIn(input);
    const prompts = messages.filter(isPrompt);
    const [prompt] = prompts;
    if (prompt === undefined) {
        return { not: "it had not been told its prompt yet" };
    }
    if (prompts.length > 1) {
        // The first one's end put a plan to a person or ran the repositories' checks, and neither log says what came of it.
        return { not: "it was past its first prompt" };
    }
    if (messages.some((message) => message["method"] === "session/cancel")) {
        return { not: "it was being stopped" };
    }
    if (ended && ![...messagesWith(output, '"id"')].some((said) => (said as Message)["method"] === undefined && (said as Message).id === prompt.id)) {
        return { not: "it was gone before its turn was over" };
    }
    const program = notes.flatMap((note) => ProgramNoteSchema.safeParse(note).data?.program ?? [])[0];
    return program === undefined ? { not: "nothing says which program it is" } : new AcpPast(program, messages, output, notes, ended);
};

/** How the agents of one runtime on this protocol are held; `name` is what the log calls them. */
export const acpHeld = (name: string): HeldEngine => ({
    name,
    relays: true,
    // Which program a turn's agent is depends on the turn, so its own is noted (`noteProgram`) and looked at once the turn's
    // launch is known (`movedSince`).
    now: async () => NOTES,
    says: (line) => {
        const message = messageIn(line) as Message | undefined;
        return message !== undefined && isPrompt(message) ? 0 : undefined;
    },
    past,
});

/**
 * Whether the turns of an agent have to share its process, which is then no turn's to hold: one that cannot load a session
 * has it in the process that opened it and nowhere else. The agent says so as it starts, so it is started to be asked,
 * once for as long as it is the same (acp-connection.ts `resumes`). Never asked for a turn that is not held: a helper's
 * (`sealed`), or one whose agent is at work already.
 */
export const sharesItsProcess = async (
    connections: Services["acpConnections"],
    { id, launch, cwd }: { readonly id: string; readonly launch: AcpLaunch; readonly cwd: string },
    { takenOver, base }: { readonly takenOver?: true; readonly base: { readonly policy: { readonly sealed?: boolean } } },
): Promise<{ readonly unheld?: true }> => {
    if (!rebuilt("held-agents") || !rebuilt("held-engines") || takenOver === true || base.policy.sealed === true) {
        return {};
    }
    // One that does not start says why as the turn starts it.
    const resumes = await connections.resumes(id, launch, cwd).catch(() => true);
    return opt("unheld", resumes ? undefined : (true as const));
};
