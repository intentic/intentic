import type { S2sContact } from "@intentic/sandbox-contract/schemas/s2s";
import { S2sGrantsSchema } from "@intentic/sandbox-contract/schemas/s2s";
import { reachAsks, reachOf } from "./reach";

const SHOP = { id: `shop`, name: `acme-shop`, daemonUrl: `https://shop.intentic.app` };
const LAB = { id: `lab`, name: `lab`, daemonUrl: `https://lab.intentic.app` };
const ME = `ada@acme.dev`;

const contact = (address: string, more: Partial<S2sContact> = {}): S2sContact => ({
    id: address,
    address,
    name: address,
    host: address,
    domains: [],
    fingerprint: `isk1:${`a`.repeat(52)}`,
    scope: { kind: `person`, person: ME },
    state: `accepted`,
    grants: S2sGrantsSchema.parse({}),
    holdsWake: false,
    notices: [],
    origin: `paired`,
    createdAt: 1,
    updatedAt: 1,
    ...more,
});
const directed = S2sGrantsSchema.parse({ task: { approve: false, turnsPerHour: 120, control: true }, files: { folders: [`docs`], write: false } });

describe(`the sandboxes this one directs`, () => {
    it(`reads the ones that take its tasks as the reader's own, by their route or the sandbox's`, () => {
        const reach = reachOf(
            [SHOP, LAB],
            [contact(`shop.intentic.app`, { theirGrants: directed }), contact(`lab.intentic.app`, { scope: { kind: `sandbox` }, theirGrants: directed })],
            `Ada@acme.dev`,
        );

        expect(reach.map(({ sandbox, by }) => [sandbox.id, by.length])).toEqual([
            [`shop`, 1],
            [`lab`, 1],
        ]);
    });

    it(`leaves out a colleague's route, a plain task grant, and a contact made by message that says so of itself`, () => {
        const plain = S2sGrantsSchema.parse({ task: { approve: false, turnsPerHour: 20 } });
        const contacts = [
            contact(`shop.intentic.app`, { scope: { kind: `person`, person: `tom@acme.dev` }, theirGrants: directed }),
            contact(`lab.intentic.app`, { theirGrants: plain }),
            contact(`lab.intentic.app`, { scope: { kind: `sandbox` }, origin: `request`, theirGrants: directed }),
        ];

        expect(reachOf([SHOP, LAB], contacts, ME).flatMap(({ by }) => by)).toEqual([]);
    });

    it(`turns one on as the reader's own route, over what they let each other do already`, () => {
        const route = contact(`shop.intentic.app`, { grants: S2sGrantsSchema.parse({ records: true }), theirGrants: S2sGrantsSchema.parse({ files: { folders: [`docs`], write: true } }) });

        const [ask, ...more] = reachAsks(reachOf([SHOP], [route], ME)[0]!, true);

        expect(more).toEqual([]);
        expect(ask).toMatchObject({
            far: { id: `shop`, name: `acme-shop` },
            scope: `person`,
            here: { message: true, wake: true, records: true },
            there: { files: { folders: [`docs`], write: true }, task: { approve: false, control: true } },
        });
    });

    it(`turns one off by taking the tasks back alone, on every contact that had them`, () => {
        const contacts = [contact(`shop.intentic.app`, { theirGrants: directed }), contact(`shop.intentic.app`, { scope: { kind: `sandbox` }, theirGrants: directed })];

        const asks = reachAsks(reachOf([SHOP], contacts, ME)[0]!, false);

        expect(asks.map(({ scope }) => scope)).toEqual([`person`, `sandbox`]);
        expect(asks.every(({ there }) => there.task === undefined && there.files !== undefined)).toBe(true);
    });
});
