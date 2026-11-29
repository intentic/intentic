import { sandboxSummary } from "../../testing/sandboxSummary";
import { personalSandboxOf } from "./personalSandbox";

describe(`personalSandboxOf`, () => {
    const shared = sandboxSummary({ id: `team`, tier: `maintainer` });
    const work = sandboxSummary({ id: `work` });
    const home = sandboxSummary({ id: `home` });

    it(`is the chosen one while the account still has it`, () => {
        expect(personalSandboxOf([shared, work, home], `home`)?.id).toBe(`home`);
    });

    it(`is the first the reader owns, in their order, until one is chosen or once the chosen one is gone`, () => {
        expect(personalSandboxOf([shared, work, home], undefined)?.id).toBe(`work`);
        expect(personalSandboxOf([shared, work, home], `removed`)?.id).toBe(`work`);
    });

    it(`is none when every sandbox is somebody else's`, () => {
        expect(personalSandboxOf([shared], undefined)).toBeUndefined();
    });
});
