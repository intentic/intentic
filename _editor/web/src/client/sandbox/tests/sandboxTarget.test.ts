import { ref } from "vue";

// targetFor must never present one sandbox's credentials to another sandbox's daemon; sandboxAuthFetch's
// belongsTo check is a backstop, but this is where the address itself must be right.

const active = ref<{ token?: string } | undefined>({ token: `connect-here` });
const activeSandboxId = ref<string | undefined>(`sbx-here`);
const daemonUrl = ref<string | undefined>(`https://here.test`);
const sandboxes = ref<
    { id: string; daemonUrl: string | null; token: string; hosted?: { region: string; warm: boolean } | null; tier?: string; localHostname?: string }[]
>([]);
jest.doMock("../useSandbox", () => ({ useSandbox: () => ({ active, activeSandboxId, daemonUrl, sandboxes }) }));

// The real useEndpoint runs on this mock: with no loopback resolved, daemonBase falls to daemonUrl.
const { currentSandboxTarget, targetFor } = await import("../sandboxTarget");

beforeEach(() => {
    sandboxes.value = [
        { id: `sbx-here`, daemonUrl: `https://here.test`, token: `connect-here` },
        { id: `sbx-laptop`, daemonUrl: `https://laptop.test`, token: `connect-laptop` },
        { id: `sbx-never`, daemonUrl: null, token: `connect-never` },
    ];
});

describe("targetFor", () => {
    // Listed for this reader, so the platform can vouch for them on it (its identity assertion); its owner ticket only
    // on a hosted machine read by its owner.
    it("addresses another sandbox at its own public URL, with its own connect token", () => {
        expect(targetFor(`sbx-laptop`)).toEqual({
            sandboxId: `sbx-laptop`,
            base: `https://laptop.test`,
            connectToken: `connect-laptop`,
            platformVouch: { ownerTicket: false },
        });
    });

    it("offers the owner ticket only for a hosted machine its owner reads", () => {
        sandboxes.value = [
            { id: `sbx-hosted`, daemonUrl: `https://hosted.test`, token: `connect-hosted`, hosted: { region: `iad`, warm: true }, tier: `owner` },
            { id: `sbx-shared`, daemonUrl: `https://shared.test`, token: `connect-shared`, hosted: { region: `iad`, warm: true }, tier: `collaborator` },
        ];
        expect([targetFor(`sbx-hosted`)?.platformVouch, targetFor(`sbx-shared`)?.platformVouch]).toEqual([{ ownerTicket: true }, { ownerTicket: false }]);
    });

    // Its home is another platform: this one's word for the reader names the row's own token, which that sandbox refuses.
    it("offers nothing of the platform's for a sandbox connected by its address, and says its token is not the sandbox's", () => {
        sandboxes.value = [
            {
                id: `sbx-elsewhere`,
                daemonUrl: `https://sandbox-aaaaaaaaaaaa.elsewhere.test`,
                token: `connect-row`,
                hosted: null,
                tier: `owner`,
                localHostname: `bbbbbbbbbbbb.local.here.test`,
            },
        ];
        expect(targetFor(`sbx-elsewhere`)).toEqual({
            sandboxId: `sbx-elsewhere`,
            base: `https://sandbox-aaaaaaaaaaaa.elsewhere.test`,
            connectToken: `connect-row`,
            byAddress: true,
        });
    });

    // Otherwise naming the active sandbox by id would quietly opt it out of its own resolved shortcut.
    it("delegates to the ordinary target when the id names the active sandbox", () => {
        expect(targetFor(`sbx-here`)).toEqual(currentSandboxTarget());
    });

    // Undefined, not a guessed empty string, so the caller reports "not answering" instead of dialing nothing.
    it("has no target for a sandbox with no address", () => {
        expect(targetFor(`sbx-never`)).toBeUndefined();
    });
});
