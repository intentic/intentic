import { setDaemonRoutes } from "../../client/sandbox/useDaemonRoutes";
import { autoApproveWorn } from "./autoApproveWorn";

afterEach(() => setDaemonRoutes(undefined));

it(`marks a sandbox's conversation that approves everything, and none on this computer, where each one starts so`, () => {
    expect([autoApproveWorn(`own`), autoApproveWorn(`inherited`), autoApproveWorn(undefined)]).toEqual([`own`, `inherited`, undefined]);
    setDaemonRoutes([`agent.run`], undefined, `folder`);
    expect(autoApproveWorn(`own`)).toBeUndefined();
});
