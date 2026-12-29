import { connect } from "node:net";
import { mirrorRequest } from "./forwarder-command.js";

// The program sshd runs for a computer paired for ports alone, whatever that computer asked for (the `command=` of its
// line in authorized_keys, mirror-key.ts). It answers setup's probe, hands a forward to the daemon's door, whose socket is
// its one argument, and refuses the rest in words the computer's agent shows. It starts no process and opens no file.
// Exit 1 and never 126 or 127: on those Mutagen would try to install its helper instead of saying what was refused.

const refuse = (why: string): never => {
    process.stderr.write(`intentic: ${why}\n`);
    process.exit(1);
};

const forward = (version: string): void => {
    const door = connect(process.argv[2] ?? "");
    door.once("connect", () => {
        door.write(`${version}\n`);
        process.stdin.pipe(door);
        door.pipe(process.stdout);
    });
    door.once("error", () => refuse("the sandbox is not ready to mirror ports yet; it is asked again shortly."));
    door.once("close", () => process.exit(1));
    process.stdout.once("error", () => door.destroy());
};

const request = mirrorRequest(process.env["SSH_ORIGINAL_COMMAND"]);
if (request.kind === "probe") {
    process.exit(0);
}
if (request.kind === "refused") {
    refuse(request.why);
} else {
    forward(request.version);
}
