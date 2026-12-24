import { conversionHorizon } from "./state-floor.js";

describe("the converted-state floor", () => {
    it("keeps a document's stricter horizon, but gives every other document the state floor", () => {
        expect(conversionHorizon(undefined)).toBe("v1.188.0");
        expect(conversionHorizon("v1.232.0")).toBe("v1.232.0");
        expect(conversionHorizon("v1.100.0")).toBe("v1.188.0");
    });
});
