import { messageIn, type SaidLine, stamped, typeOf } from "./said-lines.js";

// WHAT PASSES BETWEEN A RUNNING CLI AND AN SDK THAT DID NOT START IT. A daemon taking an agent over opens a query as it
// always does, and the SDK believes it is starting a CLI. Everything the agent has said is played to it from the first
// byte, so it and what folds its messages stand where the daemon before stood, and the two sides' own requests are told
// apart here:
//
// - The SDK's `initialize` is answered with the CLI's answer to the first one, where it names the same hooks: the CLI
//   calls a hook by its place in that list. Where the list changed, the CLI is told the new one.
// - The prompt the SDK opens with was said by the daemon before, so it goes nowhere.
// - The CLI's answers to requests of an earlier daemon go nowhere.
// - The CLI's own requests (may I run this tool, run this hook, call this in-process tool) that were answered go nowhere;
//   one still waiting is asked again, once everything said before it has been handled.
// - A call to an in-process tool that was running may have done its work. One that only asks or shows is made again; any
//   other is answered that nobody knows, and the agent looks.

// The in-process servers whose tools wait on a person, show something or load tools, and the tools of others that only wait
// or look: made again, they are the same call.
const ASKED_AGAIN: ReadonlySet<string> = new Set(["ui", "terminal", "reach", "accounts", "subagents wait", "subagents providers"]);

const isAskedAgain = (server: unknown, tool: unknown): boolean => ASKED_AGAIN.has(String(server)) || ASKED_AGAIN.has(`${String(server)} ${String(tool)}`);

const UNKNOWN_OUTCOME = "The sandbox restarted while this call was running, so what it did is not known. Look at what is there before making it again.";
const HOOK_UNKNOWN = "The sandbox restarted while this call was being checked, so it was not made. Make it again.";

/** What an earlier daemon told the agent, as its input log has it. */
export interface Told {
    // The CLI's requests that have an answer.
    readonly answered: ReadonlySet<string>;
    // The requests daemons made of the CLI.
    readonly asked: ReadonlySet<string>;
    readonly initialize: { readonly id: string; readonly hooks: string } | undefined;
    // Messages said to the model, the prompt first.
    readonly messages: number;
    // The HTTP servers a loader added to the session as it ran (harness/devices-on-demand.ts).
    readonly added: readonly string[];
}

const hooksOf = (message: SaidLine): string => JSON.stringify(message.request?.["hooks"] ?? null);

const addedIn = (servers: unknown): readonly string[] =>
    Object.entries((servers ?? {}) as Record<string, { readonly type?: unknown }>).flatMap(([name, config]) => (config?.type === "sdk" ? [] : [name]));

export const toldIn = (log: string): Told => {
    const answered = new Set<string>();
    const asked = new Set<string>();
    let initialize: Told["initialize"];
    let messages = 0;
    let added: readonly string[] = [];
    for (const line of log.split("\n")) {
        const type = typeOf(line);
        if (type === "user") {
            messages += 1;
            continue;
        }
        const message = type === "control_response" || type === "control_request" ? messageIn(line) : undefined;
        if (message?.type === "control_response" && typeof message.response?.request_id === "string") {
            answered.add(message.response.request_id);
        }
        if (message?.type === "control_request" && typeof message.request_id === "string") {
            asked.add(message.request_id);
            if (message.request?.subtype === "initialize") {
                initialize ??= { id: message.request_id, hooks: hooksOf(message) };
            }
            if (message.request?.subtype === "mcp_set_servers") {
                added = addedIn(message.request["servers"]);
            }
        }
    }
    return { answered, asked, initialize, messages, added };
};

const line = (message: object): Buffer => Buffer.from(`${JSON.stringify(message)}\n`, "utf8");

const answerTo = (requestId: string, response: object): Buffer => line({ type: "control_response", response: { subtype: "success", request_id: requestId, response } });

export interface TakeoverPorts {
    // To the SDK, as if the CLI had just said it.
    readonly toSdk: (bytes: Buffer) => void;
    // To the CLI, as if this daemon's SDK had said it.
    readonly toCli: (bytes: Buffer) => void;
    // The output the agent had made when this daemon arrived: what lies before it is played, what follows is live.
    readonly said: number;
}

// A request of the CLI's with no answer yet. `after`: the message it came behind. `past`: said before this daemon came, so
// the one before may have begun on it. `oldHooks`: said before the CLI took this daemon's hooks, so its hook is by the old
// list.
interface Waiting {
    readonly after: number;
    readonly id: string;
    readonly message: SaidLine;
    readonly bytes: Buffer;
    readonly past: boolean;
    readonly oldHooks: boolean;
}

export class TakeoverLines {
    private readonly withdrawn = new Set<string>();
    private readonly waiting: Waiting[] = [];
    // The CLI's answer to the first `initialize`, and who waits for it.
    private opening: SaidLine | undefined;
    private owedTo: string | undefined;
    private opened = false;
    private hooksChanged = false;
    private promptGone = false;
    // The end of the last message handed to the SDK, and of the last one it is done with.
    private handed = 0;
    private handled = 0;
    private played = false;
    // Every request of the past is settled and the SDK keeps up: nothing is looked into any more.
    private plain = false;

    constructor(
        private readonly told: Told,
        private readonly ports: TakeoverPorts,
    ) {}

    /** One line the agent said, ending at `end`. */
    fromCli(text: Buffer, end: number): void {
        if (this.plain) {
            this.ports.toSdk(stamped(text, end));
            return;
        }
        const type = typeOf(text);
        const message = type === "control_request" || type === "control_response" || type === "control_cancel_request" || type === "system" ? messageIn(text) : undefined;
        switch (message?.type) {
            case "control_response":
                this.cliAnswered(message, text, end);
                return;
            case "control_request":
                this.cliAsked(message, text, end);
                return;
            case "control_cancel_request":
                this.withdrawn.add(String(message.request_id));
                this.ports.toSdk(stamped(text, end));
                return;
            default:
                break;
        }
        // Tries of the past draw nothing, and the ones made while no daemon was there to answer waited for this one: counted
        // again, they could end a turn whose agent is well.
        if (message?.subtype === "api_retry" && end <= this.ports.said) {
            return;
        }
        // The SDK keeps some of what the CLI says to itself, so nobody ever says it is done with those.
        if (type !== "keep_alive" && message?.sdk_host_only !== true) {
            this.handed = end;
        }
        this.ports.toSdk(stamped(text, end));
    }

    /** The bytes handed over so far, an unfinished line's included: past `said`, everything said before this daemon came is in. */
    reached(position: number): void {
        this.played ||= position >= this.ports.said;
        this.settle();
    }

    /** Everything up to `end` has been folded and drawn. */
    done(end: number): void {
        this.handled = Math.max(this.handled, end);
        this.settle();
    }

    /** Whoever reads the messages has waited a while for the next one: whatever was handed over has been handled, or went no further. */
    starved(): void {
        this.done(this.handed);
    }

    /** Nothing of the past is left to settle, and the lines pass as they are. */
    get settled(): boolean {
        return this.plain;
    }

    /** One line the SDK says: what of it goes to the CLI, undefined for nothing. */
    fromSdk(text: string): Buffer | undefined {
        const bytes = Buffer.from(`${text}\n`, "utf8");
        const type = typeOf(text);
        if (type === "user" && !this.promptGone) {
            this.promptGone = true;
            return this.told.messages > 0 ? undefined : bytes;
        }
        const message = type === "control_request" && !this.opened ? messageIn(text) : undefined;
        if (message?.request?.subtype !== "initialize" || typeof message.request_id !== "string") {
            return bytes;
        }
        this.owedTo = message.request_id;
        if (this.told.initialize !== undefined && this.told.initialize.hooks === hooksOf(message)) {
            this.answerOpening();
            return undefined;
        }
        this.hooksChanged = this.told.initialize !== undefined;
        return bytes;
    }

    private cliAnswered(message: SaidLine, text: Buffer, end: number): void {
        const id = String(message.response?.request_id);
        if (id === this.told.initialize?.id) {
            this.opening = message;
            this.answerOpening();
            return;
        }
        if (this.told.asked.has(id)) {
            return;
        }
        this.ports.toSdk(stamped(text, end));
        if (id === this.owedTo) {
            this.opened = true;
            this.settle();
        }
    }

    private answerOpening(): void {
        if (this.owedTo === undefined || this.opening === undefined || this.opened || this.hooksChanged) {
            return;
        }
        this.opened = true;
        this.ports.toSdk(line({ ...this.opening, response: { ...this.opening.response, request_id: this.owedTo } }));
        this.settle();
    }

    private cliAsked(message: SaidLine, text: Buffer, end: number): void {
        const id = String(message.request_id);
        if (!this.told.answered.has(id)) {
            this.waiting.push({ after: this.handed, id, message, bytes: stamped(text, end), past: end <= this.ports.said, oldHooks: !this.opened });
            this.settle();
        }
    }

    // Asks what waits, each once the messages before it are handled: a tool's permission is decided on the prose and the
    // mode those left. Once nothing waits and the SDK keeps up, the lines go through as they are.
    private settle(): void {
        while (this.played && this.opened && this.waiting[0] !== undefined && this.waiting[0].after <= this.handled) {
            this.ask(this.waiting.shift()!);
        }
        this.plain = this.played && this.opened && this.waiting.length === 0 && this.handled >= this.handed;
    }

    private ask(waiting: Waiting): void {
        if (this.withdrawn.has(waiting.id)) {
            return;
        }
        const instead = this.asOfBefore(waiting);
        if (instead === undefined) {
            this.ports.toSdk(waiting.bytes);
        } else {
            this.ports.toCli(instead);
        }
    }

    // The answer to a request that cannot be put to this daemon as it was to the last one.
    private asOfBefore({ id, message: { request }, past, oldHooks }: Waiting): Buffer | undefined {
        if (request?.subtype === "hook_callback" && this.hooksChanged && oldHooks) {
            const event = (request["input"] as { readonly hook_event_name?: unknown } | undefined)?.hook_event_name;
            return answerTo(
                id,
                event === "PreToolUse"
                    ? { hookSpecificOutput: { hookEventName: event, permissionDecision: "deny", permissionDecisionReason: HOOK_UNKNOWN } }
                    : {},
            );
        }
        const call = request?.subtype === "mcp_message" ? (request["message"] as { readonly id?: unknown; readonly method?: unknown; readonly params?: { readonly name?: unknown } } | undefined) : undefined;
        if (!past || call?.method !== "tools/call" || isAskedAgain(request?.["server_name"], call.params?.name)) {
            return undefined;
        }
        return answerTo(id, { mcp_response: { jsonrpc: "2.0", id: call.id, result: { content: [{ type: "text", text: UNKNOWN_OUTCOME }], isError: true } } });
    }
}
