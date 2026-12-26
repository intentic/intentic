import "@intentic/testing/dom";
import type { SandboxSummary, SetupCode } from "@intentic/api-contract";
import { shellQuote } from "@intentic/sandbox-run/quote";
import { syncFolder } from "@intentic/sandbox-contract/ids/hostnames";
import { type EffectScope, effectScope, ref } from "vue";
import { desktopSetupLink } from "../../../app/environments/desktop";
import type { desktopInstaller } from "../../../app/environments/desktopDownloads";
import { bashCommand } from "../../../app/environments/scriptCommand";
import { sandboxSummary } from "../../../testing/sandboxSummary";
import { projectDirNameFor } from "@intentic/sandbox-contract/ids/project-dir";
import type { SetupProject } from "../setupArrival";
import { useRunStep } from "./useRunStep";

// Pins step 2 on the reader's own machine: the compose tab never overwrites the shell preference, and the app is handed
// exactly the code, row and options the command would carry.

const minted: SetupCode = { code: `vphf-3wk`, hostname: `sandbox-fa0b431303b8.sbx.intentic.dev`, expiresAt: `2026-09-23T10:10:00Z` };
const scopes: EffectScope[] = [];

const stage = (over: { mobile?: boolean; inApp?: boolean; installer?: ReturnType<typeof desktopInstaller>; project?: SetupProject } = {}) => {
    const command = { setup: ref<SetupCode | null>(null), commandReady: ref(false), launched: ref(false) };
    const row = { created: ref<SandboxSummary | null>(sandboxSummary({ id: `s1`, name: `workspace` })) };
    const reader = { mobile: ref(over.mobile ?? false), inApp: ref(over.inApp ?? false), installer: ref(over.installer) };
    const cmdOs = ref<`unix` | `windows`>(`unix`);
    const openDesktopLink = jest.fn((_link: string) => undefined);
    const scope = effectScope();
    scopes.push(scope);
    const step = scope.run(() => useRunStep({ command, row, reader, cmdOs, project: over.project, openDesktopLink }))!;
    const ready = (): void => {
        command.setup.value = minted;
        command.commandReady.value = true;
    };
    return { command, row, cmdOs, openDesktopLink, step, ready };
};

afterEach(() => {
    for (const scope of scopes.splice(0)) {
        scope.stop();
    }
});

describe(`which command is on screen`, () => {
    it(`keeps the shell preference when the compose tab is picked, and moves it for a shell`, () => {
        const { cmdOs, step } = stage();
        step.runTab.value = `compose`;
        expect({ tab: step.runTab.value, os: cmdOs.value }).toEqual({ tab: `compose`, os: `unix` });
        step.runTab.value = `windows`;
        expect({ tab: step.runTab.value, os: cmdOs.value }).toEqual({ tab: `windows`, os: `windows` });
    });
});

describe(`what rides with the command`, () => {
    it(`carries the sync folder only once sync is switched on`, () => {
        const { step, ready } = stage();
        ready();
        expect(step.syncEnabled.value).toBe(false);
        step.syncEnabled.value = true;
        const folder = syncFolder(`workspace`, minted.hostname);
        const dev = ` PLATFORM_URL=${shellQuote(`http://localhost`)} INTENTIC_AGENT_AUTH_VOLUME='intentic-dev-agent-auth' SANDBOX_IMAGE='intentic-sandbox:dev'`;
        const origin = step.webOrigin === undefined ? `` : ` WEB_ORIGIN=${shellQuote(step.webOrigin)}`;
        expect(step.selectedCommand.value).toBe(bashCommand(`sh`, `env${dev}${origin} SYNC_DIR=${shellQuote(folder)} `, minted.code));
        step.syncEnabled.value = false;
        expect(step.selectedCommand.value).toBe(bashCommand(`sh`, `env${dev}${origin} `, minted.code));
    });
});

describe(`the handoff to the app`, () => {
    it(`hands over the code, the row and what the command would carry, and marks the code as launched`, () => {
        const { command, openDesktopLink, step, ready } = stage({ inApp: true });
        ready();
        step.syncEnabled.value = true;
        step.runHere();
        expect(command.launched.value).toBe(true);
        expect(openDesktopLink.mock.calls).toEqual([
            [
                desktopSetupLink({
                    code: minted.code,
                    sandboxId: `s1`,
                    name: `workspace`,
                    syncDir: syncFolder(`workspace`, minted.hostname),
                    platformUrl: `http://localhost`,
                }),
            ],
        ]);
    });

    it(`hands over nothing before there is a code and a row`, () => {
        const { row, command, openDesktopLink, step, ready } = stage({ inApp: true });
        step.runHere();
        ready();
        row.created.value = null;
        step.runHere();
        expect(openDesktopLink).not.toHaveBeenCalled();
        expect(command.launched.value).toBe(false);
    });
});

// The app opened this page for a folder the reader picked, and kept the folder's path to itself: the page hands over
// only where the folder lands in the sandbox, and never makes up a folder to sync /work into.
describe(`a project setup`, () => {
    const project: SetupProject = { name: `My App`, dirName: projectDirNameFor(`My App`) };

    it(`hands the app the folder's place in the sandbox, and no sync folder of its own`, () => {
        const { openDesktopLink, step, ready } = stage({ inApp: true, project });
        ready();
        step.runHere();
        expect(step.syncDir.value).toBe(``);
        expect(openDesktopLink.mock.calls).toEqual([
            [desktopSetupLink({ code: minted.code, sandboxId: `s1`, name: `workspace`, project: project.dirName, platformUrl: `http://localhost` })],
        ]);
    });

    it(`builds no command that would sync /work, even with sync switched on`, () => {
        const { step, ready } = stage({ project });
        ready();
        const dev = ` PLATFORM_URL=${shellQuote(`http://localhost`)} INTENTIC_AGENT_AUTH_VOLUME='intentic-dev-agent-auth' SANDBOX_IMAGE='intentic-sandbox:dev'`;
        const origin = step.webOrigin === undefined ? `` : ` WEB_ORIGIN=${shellQuote(step.webOrigin)}`;
        step.syncEnabled.value = true;
        expect(step.selectedCommand.value).toBe(bashCommand(`sh`, `env${dev}${origin} `, minted.code));
    });
});
