import { balanceLow } from "./keyBalance";
import { endpointProviders } from "../../providers/providerCatalog";

// Nothing here reads the daemon; stubbed only so importing the query wrapper doesn't pull in the daemon client.
jest.doMock("../../../client/sandbox/sandboxRpc", () => ({ sandboxRpc: {} }));

const AT = Date.parse(`2026-11-06T12:00:00Z`);

describe(`an API key's balance`, () => {
    afterEach(() => {
        endpointProviders.value = [];
    });

    // A cap warns by share, an account's credit by what one more turn may cost.
    it(`turns to a warning near where the vendor refuses the next request`, () => {
        expect(balanceLow({ remaining: 1.5, currency: `USD`, limit: 20, measuredAt: AT })).toBe(true);
        expect(balanceLow({ remaining: 10, currency: `USD`, limit: 20, measuredAt: AT })).toBe(false);
        expect(balanceLow({ remaining: 0.8, currency: `USD`, measuredAt: AT })).toBe(true);
        expect(balanceLow({ remaining: 25, currency: `USD`, measuredAt: AT })).toBe(false);
    });
});
