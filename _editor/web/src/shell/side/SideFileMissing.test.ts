// The card a file tab shows when no file is behind it: what was asked, in whose copy, and what it may have meant, each
// of which opens in the card's place.
import "@intentic/testing/dom";
import type { WorkspaceResolve } from "@intentic/sandbox-contract/schemas/workspace/workspace-tree";
import { computed, nextTick } from "vue";
import { mounting } from "../../testing/mounting";

const lookUpWorkspaceRef = jest.fn(async (_path: string, _scope: { agent: string | undefined }): Promise<WorkspaceResolve | undefined> => ({}));
jest.doMock("../../models/workspace/files/resolveFileRef", () => ({ lookUpWorkspaceRef }));
jest.doMock("../../features/workspace/health/scopeTitle", () => ({ useScopeTitle: () => computed(() => `Intentic bare-metal OS`) }));

const { default: SideFileMissing } = await import("./SideFileMissing.vue");
const { closeAllTabs, useSidePanel } = await import("../../workbench/side/sideTabs");
const { useQuickOpen } = await import("../../workbench/commands/useQuickOpen");

const panel = useSidePanel();

const draw = mounting();
const mount = async (props: {
    reference: string;
    agent?: string;
    gone?: boolean;
    nearby?: readonly string[];
    line?: number;
}): Promise<HTMLElement> => {
    const host = draw(SideFileMissing, props);
    await new Promise((resolve) => setTimeout(resolve, 0));
    await nextTick();
    return host;
};

const suggestionNames = (host: HTMLElement): string[] =>
    [...host.querySelectorAll(`button[title]`)].map((button) => button.getAttribute(`title`) ?? ``);

beforeEach(() => {
    lookUpWorkspaceRef.mockClear();
    closeAllTabs();
    useQuickOpen().mounted.value = false;
});
it(`says what was asked and in whose copy, and offers what the opener already learned, without asking again`, async () => {
    const host = await mount({
        reference: `installer/config.toml`,
        agent: `crisp-maple-eucl`,
        nearby: [`intentic/_hosts/installer/bib-config.toml`],
    });
    expect(host.textContent).toContain(`config.toml`);
    expect(host.textContent).toContain(`installer/config.toml`);
    expect(host.textContent).toContain(`Intentic bare-metal OS`);
    expect(suggestionNames(host)).toEqual([`intentic/_hosts/installer/bib-config.toml`]);
    expect(lookUpWorkspaceRef).not.toHaveBeenCalled();
});

it(`opens a picked suggestion in the card's place, in the same copy`, async () => {
    const host = await mount({
        reference: `installer/config.toml`,
        agent: `crisp-maple-eucl`,
        nearby: [`intentic/_hosts/installer/bib-config.toml`],
        line: 7,
    });
    host.querySelector<HTMLButtonElement>(`button[title]`)?.click();
    await nextTick();
    expect(panel.tabs.value.map((tab) => tab.input)).toEqual([{ path: `intentic/_hosts/installer/bib-config.toml`, agent: `crisp-maple-eucl` }]);
    expect(Object.values(panel.jumps.value)[0]?.line).toBe(7);
});

it(`asks again for a file that went while open, and offers where it is now`, async () => {
    lookUpWorkspaceRef.mockResolvedValue({ path: `_hosts/installer/bib-config.toml`, renamedFrom: `_hosts/installer/config.toml` });
    const host = await mount({ reference: `_hosts/installer/config.toml`, gone: true });
    expect(lookUpWorkspaceRef).toHaveBeenCalledWith(`_hosts/installer/config.toml`, { agent: undefined });
    expect(suggestionNames(host)).toEqual([`_hosts/installer/bib-config.toml`]);
});
