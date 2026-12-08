import { resolve } from "node:path";
import { errorMessage } from "@intentic/base/errors";
import { readGatewayUrl } from "@intentic/connector-runtime";

// The agent's WhatsApp Agent tool (`bin/whatsapp-agent`). The API key lives in the gateway process, never in the agent's
// environment, so every command forwards to the gateway's loopback control surface, whose address the gateway
// publishes for readGatewayUrl. There is one recipient, the owner: an agent can message nobody else, so no command
// names a chat.
// The agent-CLI contract: everything, errors included, goes to stdout, since an agent drops stderr; exit 0 is an answer,
// 2 anything else (a usage error, a gateway that is down or refused).

const USAGE = `usage: whatsapp-agent <command>
  send <text…>                  message the owner in the agent's WhatsApp chat
  send-file <path> [caption…]   send them a file: .jpg/.png as a photo, .mp4 as a video, audio as a file to play,
                                .webp as a sticker, anything else as a document
  download <mediaId>            save a photo, voice note or document the owner sent and print its path
  status                        the connected agents, and whether each has heard from its owner yet`;

interface GatewayRequest {
    readonly path: string;
    readonly init: RequestInit;
}

type Payload = Readonly<Record<string, string | undefined>>;

const post = (path: string, payload: Payload): GatewayRequest => ({
    path,
    init: { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) },
});

export interface CliIo {
    readonly gatewayUrl: () => Promise<string | undefined>;
    readonly fetch: (url: string, init: RequestInit) => Promise<Response>;
    readonly write: (text: string) => void;
    // Where a relative path is read from: the agent's own directory, not the gateway's.
    readonly cwd: string;
}

// Each command: how many arguments it needs at least, and the request it becomes.
type CommandSpec = readonly [number, (rest: readonly string[], cwd: string) => GatewayRequest];
const COMMANDS = new Map<string, CommandSpec>([
    ["send", [1, (rest) => post("/send", { text: rest.join(" ") })]],
    ["send-file", [1, ([path = "", ...caption], cwd) => post("/send-file", { path: resolve(cwd, path), caption: caption.join(" ") })]],
    ["download", [1, ([id]) => post("/download", { id })]],
    ["status", [0, () => ({ path: "/status", init: {} })]],
]);

const line = (text: string): string => (text.endsWith("\n") ? text : `${text}\n`);

// Runs one command and returns its exit code; what it prints goes through `io.write`.
export const runAgentCli = async (argv: readonly string[], io: CliIo): Promise<number> => {
    const [command = "", ...rest] = argv;
    const spec = COMMANDS.get(command);
    if (spec === undefined || rest.length < spec[0]) {
        io.write(line(USAGE));
        return 2;
    }
    const base = await io.gatewayUrl();
    if (base === undefined) {
        io.write("whatsapp-agent: the WhatsApp Agent gateway isn't running yet (no gateway.url). It starts with the sandbox once the card exists, wait a moment and retry.\n");
        return 2;
    }
    const request = spec[1](rest, io.cwd);
    let res: Response;
    try {
        res = await io.fetch(`${base}${request.path}`, request.init);
    } catch (error) {
        io.write(`whatsapp-agent: the WhatsApp Agent gateway did not answer (${errorMessage(error)}), it may be restarting. Retry in a few seconds.\n`);
        return 2;
    }
    const body = await res.text();
    io.write(line(res.ok ? body : `whatsapp-agent: ${body}`));
    return res.ok ? 0 : 2;
};

export const main = async (): Promise<void> => {
    process.exitCode = await runAgentCli(process.argv.slice(2), {
        gatewayUrl: () => readGatewayUrl("whatsapp-agent"),
        fetch: (url, init) => fetch(url, init),
        write: (text) => void process.stdout.write(text),
        cwd: process.cwd(),
    });
};
