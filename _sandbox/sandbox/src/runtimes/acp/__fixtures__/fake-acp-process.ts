import { Readable, Writable } from "node:stream";
import { webStream } from "@intentic/base/web-stream";
import { ndJsonStream } from "@agentclientprotocol/sdk/unstable";
import { fakeAcpAgentApp } from "./fake-acp-agent.js";

// The same fake agent over stdio, for tests of the production connection's routing. What only a process can do is read off
// its arguments: `dies` ends it as it hears its first prompt, by the signal named or with the code, its last words on stderr.
const [, , how, by] = process.argv;
if (how === "stillborn") {
    process.stderr.write("ConnectionRefusedError: nothing listens\n");
    process.exit(Number(by));
}
if (how === "dies") {
    process.stdin.on("data", (chunk: Buffer) => {
        if (chunk.includes("session/prompt")) {
            process.stderr.write("no room left\n", () => (by?.startsWith("SIG") === true ? process.kill(process.pid, by) : process.exit(Number(by))));
        }
    });
}
fakeAcpAgentApp().connect(ndJsonStream(Writable.toWeb(process.stdout), webStream<Uint8Array>(Readable.toWeb(process.stdin))));
