import { freshImport } from "@intentic/testing/bun";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import type { DockerStart } from "../desktop";
import { stubMediaQueries } from "../mediaQueries.testing";

stubMediaQueries();

afterEach(() => clearMocks());

// Pressed from a folder window's card (host.ts `act`), where the Docker card is not drawn: a start that did not bring the
// engine up has to reject, in the card's own words, or the press reads as done. No catalog is registered: words are keys.
it.each<[DockerStart, string, boolean]>([
    [{ outcome: `wouldNotStart`, detail: `Docker Desktop exited` }, `desktop.docker.dockerWouldntStart. desktop.docker.tryOpeningItYourself`, false],
    [{ outcome: `ready`, detail: `` }, `went through`, true],
])(`says how a start of the engine ended, and has the folders' setups look again once it is up: %j`, async (answer, words, looksAgain) => {
    const calls: string[] = [];
    mockIPC((command) => {
        calls.push(command);
        return command === `docker_start` ? answer : command === `docker_listening` ? answer.outcome === `ready` : command === `sandbox_list` || command === `machine_agents` ? [] : null;
    });
    const docker = await freshImport<typeof import("./docker")>("./docker", import.meta.url);
    const said = await docker.startDockerAndSay().then(
        () => `went through`,
        (error: unknown) => (error instanceof Error ? error.message : `not an Error`),
    );
    expect([said, docker.dockerReport.value, calls.includes(`folder_setup_check`)]).toEqual([words, answer, looksAgain]);
});
