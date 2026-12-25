import { unstubbed } from "@intentic/testing";
import type { RelayServices } from "../../hosts/devices/device-tool-relay.js";
import { AppRefusal } from "../source.js";
import { deviceMachine } from "./device-machine.js";

// The computer's app tools as the source reaches them: through the hub's MCP door, as every relayed machine tool is.
// What comes back is read against its schema, and whatever goes wrong is the source's refusal.

const machineAnswering = (answer: { text: string; isError?: boolean } | Error) => {
    const services: RelayServices = {
        hostHub: unstubbed<RelayServices["hostHub"]>("hostHub", {
            knownTools: () => undefined,
            mcp: async () => {
                if (answer instanceof Error) {
                    throw answer;
                }
                return { jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: answer.text }], isError: answer.isError === true } };
            },
        }),
    };
    return deviceMachine(services);
};

const refusal = async (work: Promise<unknown>): Promise<AppRefusal> => {
    const error = await work.then(
        () => undefined,
        (thrown: Error) => thrown,
    );
    if (!(error instanceof AppRefusal)) {
        throw new Error(`expected a refusal, got ${String(error)}`);
    }
    return error;
};

test("the computer's own refusal is refused in its words, and anything else failed", async () => {
    const said = await refusal(
        machineAnswering({ text: 'Refused: "Run programs this sandbox sends" is switched off for this device.', isError: true }).launch("rog", "gimp"),
    );
    expect([said.kind, said.message]).toEqual(["refused", 'Refused: "Run programs this sandbox sends" is switched off for this device.']);
    const garbled = await refusal(machineAnswering({ text: "not json" }).installed("rog"));
    expect([garbled.kind, garbled.message]).toEqual(["failed", `"rog" answered installed_apps with something other than what it promises: "not json"`]);
    const gone = await refusal(machineAnswering(new Error("socket closed")).cancel("rog", "job-1"));
    expect(gone.kind).toBe("failed");
});
