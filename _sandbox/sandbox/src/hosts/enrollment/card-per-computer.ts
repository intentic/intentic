import { isDerivedMachineId } from "@intentic/sandbox-contract/schemas/hosts";
import { capabilityCtx } from "../../capabilities/capability.js";
import { deviceHandler } from "../../capabilities/handlers/device.handler.js";
import type { Services } from "../../composition.js";

/* THE CARD A COMPUTER CONNECTS TO WITH A KEY SEVERAL ARE INSTALLED WITH (2026-12-26): the one it had, by the computer it says
   it is, which Intentic OS says alike after every install; else the key's own card while no computer has it; else a new
   one with that card's switches. */

// As many as one stick brings in before its key has to be saved again: a key that got out adds this many cards and no more.
const CARDS_PER_KEY = 200;

export const cardPerComputer = async (services: Services, card: string, machineId: string | undefined): Promise<string | undefined> => {
    const records = (await services.hosts.records()).value.filter((held) => held.card !== "");
    if (machineId === undefined || isDerivedMachineId(machineId)) {
        return card;
    }
    const known = records.find((held) => held.machineId === machineId);
    if (known !== undefined || !records.some((held) => held.card === card)) {
        return known?.card ?? card;
    }
    const cards = await services.capabilities.list();
    const like = cards.find((held) => held.id === card);
    if (like?.kind !== "device") {
        return card;
    }
    const taken = new Set(cards.map((held) => held.id.toLowerCase()));
    const id = Array.from({ length: CARDS_PER_KEY - 1 }, (_, at) => `${card}-${at + 2}`).find((name) => !taken.has(name.toLowerCase()));
    if (id === undefined) {
        return undefined;
    }
    // Drains the handler's progress frames, which nobody is there to read; what it writes is the computer's skill.
    for await (const frame of deviceHandler.apply(capabilityCtx(services), id, like.config)) {
        void frame;
    }
    await services.capabilities.upsert({ id, kind: "device", config: like.config });
    services.logger.info({ card: id, like: card }, "hosts: a computer got a card of its own by a standing key for several");
    return id;
};
