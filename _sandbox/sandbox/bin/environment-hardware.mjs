// `environment hardware`: what a computer must have to run this sandbox's environment, the one part of it no image can
// carry. Asked and set through the daemon (GET and PUT /environment/hardware), which keeps it beside the overlay
// in .intentic/config/environment.hardware.json, so it travels with the workspace and in a sandbox.toml. The words are the
// ones `remote-run --needs` takes for one command, plus the processor type.

import { call, die, refusalOf } from "./needs-cli.mjs";

const COMMAND = "environment hardware";

const PROCESSORS = { x64: "x64", x86_64: "x64", amd64: "x64", arm64: "arm64", aarch64: "arm64" };
const TO_MB = { m: 1, g: 1024, t: 1024 * 1024 };

// One word of the ask, as the field it sets; undefined for one a computer cannot be asked for.
const needOf = (word) => {
    if (/^gpu$/iu.test(word)) {
        return { gpu: true };
    }
    const memory = /^mem(?:ory)?=(\d+(?:\.\d+)?)\s*([mgt])i?b?$/iu.exec(word);
    if (memory !== null) {
        return { memoryMb: Math.max(1, Math.ceil(Number(memory[1]) * TO_MB[memory[2].toLowerCase()])) };
    }
    const processor = PROCESSORS[/^(?:processor|cpu|arch)=(.+)$/iu.exec(word)?.[1]?.toLowerCase()];
    return processor === undefined ? undefined : { processor };
};

const gigabytes = (mb) => `${Math.round((mb / 1024) * 10) / 10} GB`;

const said = ({ gpu, memoryMb, processor }) =>
    [gpu === true ? "a GPU" : "", memoryMb === undefined ? "" : `${gigabytes(memoryMb)} of memory`, processor === undefined ? "" : `a processor of type ${processor}`]
        .filter((part) => part !== "")
        .join(", ");

const NAMES = { gpu: "GPU", memoryMb: "memory", processor: "processor type" };

const report = ({ hardware }) =>
    said(hardware.needs) === ""
        ? "This environment asks nothing in particular of a computer.\n"
        : `This environment needs: ${said(hardware.needs)}.\n${
              hardware.lacks.length === 0
                  ? "This sandbox has all of it where it runs now.\n"
                  : `This sandbox does not have it all where it runs now: ${hardware.lacks.map((need) => NAMES[need] ?? need).join(", ")}.\n`
          }`;

export const hardwareCommand = async (args) => {
    const clear = args.includes("--clear");
    const words = args.filter((word) => word !== "--clear").flatMap((word) => word.split(",")).filter((word) => word !== "");
    const unknown = words.filter((word) => needOf(word) === undefined);
    if (unknown.length > 0) {
        return die(COMMAND, `"${unknown.join(" ")}" is not something a computer can be asked for: gpu, memory=<size, such as 32G>, processor=<x64 or arm64>`);
    }
    if (clear && words.length > 0) {
        return die(COMMAND, "--clear takes every need away, so it goes alone");
    }
    const asks = clear || words.length > 0;
    const { status, text } = asks
        ? await call(COMMAND, "PUT", "/environment/hardware", JSON.stringify(Object.assign({}, ...words.map(needOf))))
        : await call(COMMAND, "GET", "/environment/hardware");
    if (status < 200 || status >= 300) {
        return die(COMMAND, refusalOf(text));
    }
    process.stdout.write(report(JSON.parse(text)));
};
