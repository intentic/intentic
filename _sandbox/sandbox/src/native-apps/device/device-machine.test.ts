import type { DeviceAppJob } from "@intentic/sandbox-contract/schemas/device-apps";
import { unstubbed } from "@intentic/testing";
import { z } from "zod";
import type { RelayServices } from "../../hosts/devices/device-tool-relay.js";
import { AppRefusal } from "../source.js";
import { deviceMachine } from "./device-machine.js";

// The computer's app tools as the source reaches them: through the hub's MCP door, as every relayed machine tool is.
// What comes back is read against its schema, and whatever goes wrong is the source's refusal.

const RequestSchema = z.object({ params: z.object({ name: z.string(), arguments: z.record(z.string(), z.unknown()) }) });

const machineAnswering = (answer: (tool: string, args: Record<string, unknown>) => { text: string; isError?: boolean } | Error) => {
    const sent: string[] = [];
    const services: RelayServices = {
        hostHub: unstubbed<RelayServices["hostHub"]>("hostHub", {
            knownTools: () => undefined,
            mcp: async (_id, payload) => {
                const { name, arguments: args } = RequestSchema.parse(payload).params;
                sent.push(`${name} ${JSON.stringify(args)}`);
                const said = answer(name, args);
                if (said instanceof Error) {
                    throw said;
                }
                return { jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: said.text }], isError: said.isError === true } };
            },
        }),
    };
    return { machine: deviceMachine(services), sent };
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

const JOB: DeviceAppJob = { id: "job-1", op: "install", name: "GIMP", phase: "queued", startedAt: "2026-12-21T10:00:00.000Z", updatedAt: "2026-12-21T10:00:00.000Z" };

test("an install sends the manager's package and the listing, and reads back the job", async () => {
    const { machine, sent } = machineAnswering(() => ({ text: JSON.stringify(JOB) }));
    expect(await machine.install("rog", { manager: "winget", package: "GIMP.GIMP", name: "GIMP", listing: "gimp" })).toEqual(JOB);
    expect(sent).toEqual([`install_app ${JSON.stringify({ manager: "winget", package: "GIMP.GIMP", name: "GIMP", listing: "gimp" })}`]);
});

test("the computer's own refusal is refused in its words, and anything else failed", async () => {
    const said = await refusal(
        machineAnswering(() => ({ text: 'Refused: "Run programs this sandbox sends" is switched off for this device.', isError: true })).machine.launch("rog", "gimp"),
    );
    expect([said.kind, said.message]).toEqual(["refused", 'Refused: "Run programs this sandbox sends" is switched off for this device.']);
    const garbled = await refusal(machineAnswering(() => ({ text: "not json" })).machine.installed("rog"));
    expect([garbled.kind, garbled.message]).toEqual(["failed", `"rog" answered installed_apps with something other than what it promises: "not json"`]);
    const gone = await refusal(machineAnswering(() => new Error("socket closed")).machine.cancel("rog", "job-1"));
    expect(gone.kind).toBe("failed");
});
