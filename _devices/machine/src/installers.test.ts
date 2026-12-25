import { readFileSync } from "node:fs";
import { join } from "node:path";
import { INSTALL_SCRIPTS, INSTALL_SCRIPTS_DIR } from "@intentic/constants";
import { repoRoot } from "@intentic/constants/node";

// The four installers that put this agent on a machine (curl|sh / irm|iex) import nothing, so each dialect's bootstrap
// block exists twice. Every other install decision runs from `setup` (install.ts).

const START = `# ---- bootstrap the agent binary (identical in`;
const END = `# ---- end of the agent binary bootstrap ----`;

const script = (key: keyof typeof INSTALL_SCRIPTS): { readonly path: string; readonly text: string } => {
    const path = join(repoRoot(import.meta.url), INSTALL_SCRIPTS_DIR, INSTALL_SCRIPTS[key].file);
    return { path, text: readFileSync(path, "utf8") };
};

/** The marked block, or undefined when the script carries none, itself a failure for these four. */
const bootstrapBlock = (text: string): string | undefined => {
    const start = text.indexOf(START);
    const end = text.indexOf(END);
    return start === -1 || end < start ? undefined : text.slice(start, end + END.length);
};

test.each([
    ["sh", "deviceSh", "desktopSh"],
    ["PowerShell", "devicePs1", "desktopPs1"],
] as const)("the %s installers bootstrap the agent by one block, byte for byte the same in both", (_dialect, deviceKey, syncKey) => {
    const [device, sync] = [script(deviceKey), script(syncKey)];
    const block = bootstrapBlock(device.text ?? "");
    expect(block, `${device.path} carries no bootstrap block (its markers are missing or reordered)`).toEqual(expect.any(String));
    expect(bootstrapBlock(sync.text ?? ""), `${sync.path} and ${device.path} bootstrap the agent differently: these files cannot share code, so fix the one that drifted.`).toBe(block);
});
