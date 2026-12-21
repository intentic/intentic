// What the wallet card's save hands the platform's signer: the caps it had before, and since 2026-12-21 the ceiling it
// signs to without the owner's approval (the per-payment one when the form leaves it empty, so a wallet saved again
// behaves as it did), the host lists as the daemon reads the same text, and whether an approval takes a passkey.
import "@intentic/testing/dom";
import type { WalletPolicy } from "@intentic/api-contract";

const setPolicy = jest.fn(async (policy: WalletPolicy) => ({ ...policy }));

const { pushWalletPolicy, walletHostsOf, walletPolicyOf } = await import("./walletPolicy");

describe(`the policy a wallet card pushes`, () => {
    it(`keeps today's behaviour when only the caps are set: unasked up to the per-payment ceiling, any host, no passkey`, () => {
        expect(walletPolicyOf({ network: `eip155:84532`, perPaymentMaxUsd: `2.00`, dailyCapUsd: `10.00` })).toEqual({
            network: `eip155:84532`,
            perPaymentMaxUsd: `2.00`,
            dailyCapUsd: `10.00`,
            unaskedMaxUsd: `2.00`,
            allowHosts: [],
            denyHosts: [],
            requirePasskey: false,
        });
    });

    it(`carries the owner's own ceiling, host lists and passkey switch`, () => {
        expect(
            walletPolicyOf({
                perPaymentMaxUsd: `5.00`,
                dailyCapUsd: `20.00`,
                unaskedMaxUsd: `0.50`,
                allow: `api.example.com, Data.Example.org\nhttps://feeds.example.net/v1/prices`,
                deny: `sketchy.example.`,
                requirePasskey: `on`,
            }),
        ).toEqual({
            network: `eip155:8453`,
            perPaymentMaxUsd: `5.00`,
            dailyCapUsd: `20.00`,
            unaskedMaxUsd: `0.50`,
            allowHosts: [`api.example.com`, `data.example.org`, `feeds.example.net`],
            denyHosts: [`sketchy.example`],
            requirePasskey: true,
        });
    });

    it(`sends it over the owner's session`, async () => {
        await pushWalletPolicy({ perPaymentMaxUsd: `1.00`, dailyCapUsd: `5.00` }, setPolicy);
        expect(setPolicy.mock.calls.at(-1)?.[0]).toMatchObject({ perPaymentMaxUsd: `1.00`, unaskedMaxUsd: `1.00`, requirePasskey: false });
    });
});

describe(`a host list as typed`, () => {
    it(`drops blanks and repeats, and keeps an entry that is no host name rather than emptying the list`, () => {
        expect(walletHostsOf(` \n, api.example.com ,API.example.com\n`)).toEqual([`api.example.com`]);
        expect(walletHostsOf(`not a host`)).toEqual([`not a host`]);
        expect(walletHostsOf(undefined)).toEqual([]);
    });
});
