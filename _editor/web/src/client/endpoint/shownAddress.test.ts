// The open sandbox's addresses as a person reads them: under the owner's domain once the platform names one on the row,
// and as they were minted for every other sandbox, address and moment.
import "@intentic/testing/dom";
import type { SandboxSummary } from "@intentic/api-contract";
import { shownAddress } from "@intentic/ui";
import { computed, ref } from "vue";
import { sandboxSummary } from "../../testing/sandboxSummary";
import { installShownAddresses } from "./shownAddress";

const MINTED = `https://preview-web-abcdef012345.sbx.example.test/cart`;

it(`follows the open sandbox's own domain as its row says it`, () => {
    const active = ref<SandboxSummary>();
    installShownAddresses({ active: computed(() => active.value) });
    expect(shownAddress(MINTED)).toBe(MINTED);
    active.value = sandboxSummary({ id: `s1`, daemonUrl: `https://sandbox-abcdef012345.sbx.example.test` });
    expect(shownAddress(MINTED)).toBe(MINTED);
    active.value = { ...active.value, ownDomain: `dev.acme.test` };
    expect(shownAddress(MINTED)).toBe(`https://web.dev.acme.test/cart`);
    expect(shownAddress(`https://preview-web-000000000000.sbx.example.test/`)).toBe(`https://preview-web-000000000000.sbx.example.test/`);
    active.value = sandboxSummary({ id: `s2`, daemonUrl: `https://sandbox-000000000000.sbx.example.test` });
    expect(shownAddress(MINTED)).toBe(MINTED);
});
