import { parsePhonePairingCode } from "@intentic/sandbox-contract/protocol/doors/phone-links";
import { cardFor, connectThisPhone } from "./connectThisPhone";

const never = (): boolean => false;

describe(`cardFor`, () => {
    it(`makes a card named after the phone, clear of the names already taken`, () => {
        expect(cardFor(`Pixel 8`, [], never)).toEqual({ id: `pixel-8`, fresh: true });
        expect(cardFor(`Pixel 8`, [{ id: `pixel-8`, kind: `phone` }], () => true)).toEqual({ id: `pixel-8-2`, fresh: true });
        expect(cardFor(`Mail`, [{ id: `mail`, kind: `mcp` }], never)).toEqual({ id: `mail-2`, fresh: true });
        expect(cardFor(`  `, [], never)).toEqual({ id: `phone`, fresh: true });
    });

    it(`goes on with one nobody finished pairing`, () => {
        expect(cardFor(`Pixel 8`, [{ id: `pixel-8`, kind: `phone` }], never)).toEqual({ id: `pixel-8`, fresh: false });
    });
});

describe(`connectThisPhone`, () => {
    it(`adds the card, then mints the pairing its link carries`, async () => {
        const asked: string[] = [];
        const { id, link } = await connectThisPhone(`Pixel 8`, {
            cards: [],
            paired: never,
            add: async (input) => void asked.push(`add ${input.id} ${input.config[`platform`] ?? ``}`),
            pair: async (card) => {
                asked.push(`pair ${card}`);
                return `once`;
            },
            sandboxUrl: `https://box.example`,
        });
        expect(asked).toEqual([`add pixel-8 android`, `pair pixel-8`]);
        expect(id).toBe(`pixel-8`);
        expect(parsePhonePairingCode(link ?? ``)).toEqual({ url: `https://box.example`, token: `once` });
    });

    it(`answers no link where no pairing was minted`, async () => {
        const steps = { cards: [{ id: `pixel-8`, kind: `phone` as const }], paired: never, add: () => Promise.reject(new Error(`not asked`)), pair: () => Promise.resolve(undefined), sandboxUrl: `https://box.example` };
        expect(await connectThisPhone(`Pixel 8`, steps)).toEqual({ id: `pixel-8` });
    });
});
