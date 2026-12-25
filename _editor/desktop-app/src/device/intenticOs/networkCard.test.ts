import type { IntenticOsWifiNetwork } from "@intentic/sandbox-contract/schemas/intentic-os";
import { example, GOLDEN } from "./golden.testing";
import { asksPassword, networksDrawn, networksShown, onlineOf } from "./networkCard";

const network = (fields: Partial<IntenticOsWifiNetwork>): IntenticOsWifiNetwork => ({ ssid: `Net`, signal: 50, secured: true, known: false, active: false, ...fields });

it(`says how this computer is online, and offline whatever network it last was on`, () => {
    expect(GOLDEN.networkStatus.map(onlineOf)).toEqual([{ kind: `wifi`, name: `Home Fiber`, strength: 3 }, { kind: `wired` }, { kind: `offline` }]);
    expect(onlineOf({ connected: false, kind: `wifi`, name: `Home`, signal: 80 })).toEqual({ kind: `offline` });
});

it(`lists the network in use first, then those joined before, then the rest, each strongest first, and none without a name`, () => {
    const networks = [
        network({ ssid: `weak`, signal: 20 }),
        network({ ssid: `known weak`, signal: 10, known: true }),
        network({ ssid: `strong`, signal: 90 }),
        network({ ssid: ``, signal: 99 }),
        network({ ssid: `in use`, signal: 5, active: true, known: true }),
    ];
    expect(networksShown({ adapter: true, enabled: true, networks }).map((each) => each.ssid)).toEqual([`in use`, `known weak`, `strong`, `weak`]);
    // Before the first look answers, the one in use as the quick status names it.
    expect(networksDrawn(undefined, example(GOLDEN.networkStatus, 0)).map((each) => each.ssid)).toEqual([`Home Fiber`]);
    expect(networksDrawn(undefined, example(GOLDEN.networkStatus, 1))).toEqual([]);
});

it(`asks for a password first only where it is locked and this computer has not joined it before`, () => {
    expect([{}, { secured: false }, { known: true }, { active: true }].map((fields) => asksPassword(network(fields)))).toEqual([true, false, false, false]);
});
