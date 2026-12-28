import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runnerContract } from "@intentic/sandbox-contract/contracts/runner.contract";
import type { RunnerNixOutcome } from "@intentic/sandbox-contract/protocol/doors/runner-protocol";
import { unstubbed } from "@intentic/testing";
import { waitFor } from "@intentic/testing/bun";
import { ORPCError } from "@orpc/client";
import { implement } from "@orpc/server";
import type { Services } from "../composition.js";
import { createNixCatchUp, type NixDeclarationSent } from "../environment/nix/nix-catch-up.js";
import { type NixDeclarationFile, readNixDeclaration, writeNixDeclaration } from "../environment/nix/nix-declaration.js";
import { nixPackagesPath } from "../environment/nix/nix-profile.js";
import { orpcLink } from "../peers/orpc-link.testing.js";
import { nixDeclarationFollower, pushNixDeclaration } from "./runner-nix.js";
import type { RunnerClient } from "./runner-peer.js";
import { declareNixHere } from "./runner-service.js";

const scratch = (): string => mkdtempSync(join(tmpdir(), "runner-nix-"));
const file = (path: string, text: string): NixDeclarationFile => ({ path, bytesBase64: Buffer.from(text).toString("base64") });
const packagesText = (...attrs: string[]): string => `[\n# intentic:packages:begin\n${attrs.join("\n")}\n# intentic:packages:end\n]\n`;

const parentOf = (root: string, clients: Record<string, RunnerClient | undefined>) => {
    const logged: { level: string; fields: unknown; line: string }[] = [];
    const at = (level: string) => (fields: unknown, line?: string) => void logged.push({ level, fields, line: line ?? "" });
    const services = unstubbed<Services>("services", {
        workspace: unstubbed<Services["workspace"]>("workspace", { root }),
        runners: unstubbed<Services["runners"]>("runners", { list: async () => Object.keys(clients).map((id) => ({ id, card: id })) }),
        runnerHub: unstubbed<Services["runnerHub"]>("runnerHub", { client: (id: string) => clients[id] }),
        logger: unstubbed<Services["logger"]>("logger", { info: at("info"), warn: at("warn") }),
    });
    return { services, logged };
};

const answering = (declareNix: (sent: NixDeclarationSent) => Promise<RunnerNixOutcome>): RunnerClient =>
    unstubbed<RunnerClient>("runner", { declareNix });

// omen's runner from 12-15 on: idle, no profile, and given no work whose pull was to bring the declaration.
test("an idle runner that connects is sent the declaration, keeps it and builds the packages", async () => {
    const parentRoot = scratch();
    const runnerRoot = scratch();
    await writeNixDeclaration(parentRoot, [file("packages.nix", packagesText("intentic.rust", "fd"))]);
    const restores: string[] = [];
    const judged: number[] = [];
    const catchUp = createNixCatchUp({
        workspaceRoot: runnerRoot,
        profile: async () => undefined,
        profileBytes: async () => undefined,
        judge: async (bytes) => {
            judged.push(bytes);
            return { allowed: true };
        },
        restore: async (at) => void restores.push(at),
    });
    const os = implement(runnerContract);
    // Only the call under test is served, over the wire's own encoding.
    const link = await orpcLink<RunnerClient>({ declareNix: os.declareNix.handler(({ input }) => declareNixHere(runnerRoot, catchUp, input)) });
    try {
        const { services, logged } = parentOf(parentRoot, { omen: link.client });
        await pushNixDeclaration(services, "omen", async () => 18_316_248_768);
        expect(await readNixDeclaration(runnerRoot)).toEqual(await readNixDeclaration(parentRoot));
        expect(restores).toEqual([runnerRoot]);
        expect(judged).toEqual([18_316_248_768]);
        expect(logged.map(({ level, line }) => [level, line])).toEqual([
            ["info", "runners: this runner is building the Nix packages its profile lacks"],
        ]);
    } finally {
        await link.close();
    }
});

test("a declaration with a path outside its folder is refused before a file is touched", async () => {
    const root = scratch();
    const catchUp = async (): Promise<RunnerNixOutcome> => {
        throw new Error("reached the catch-up");
    };
    await expect(declareNixHere(root, catchUp, { files: [file("packages.nix", ""), file("../../../out.nix", "")] })).rejects.toThrow(
        "outside its folder",
    );
    expect(await readNixDeclaration(root)).toBeUndefined();
});

test("nothing is sent without a declaration or to a runner that is away, and a runner too old for it is no fault", async () => {
    const root = scratch();
    const sent: NixDeclarationSent[] = [];
    const taking = answering(async (input) => {
        sent.push(input);
        return { state: "current" };
    });
    const old = answering(async () => {
        throw new ORPCError("NOT_FOUND");
    });
    const { services, logged } = parentOf(root, { rig: taking, old, away: undefined });
    const unmeasured = async (): Promise<undefined> => undefined;
    await pushNixDeclaration(services, "rig", unmeasured);
    expect(sent).toEqual([]);
    await writeNixDeclaration(root, [file("packages.nix", packagesText("fd"))]);
    await pushNixDeclaration(services, "away", unmeasured);
    expect(logged).toEqual([]);
    await pushNixDeclaration(services, "rig", unmeasured);
    expect(sent).toEqual([{ files: [file("packages.nix", packagesText("fd"))] }]);
    await pushNixDeclaration(services, "old", unmeasured);
    expect(logged.map(({ level }) => level)).toEqual(["info", "info"]);
});

test("a runner without room for the packages is a warning that says why", async () => {
    const root = scratch();
    await writeNixDeclaration(root, [file("packages.nix", packagesText("fd"))]);
    const { services, logged } = parentOf(root, { omen: answering(async () => ({ state: "no-room", detail: "its disk has 9 GB free" })) });
    await pushNixDeclaration(services, "omen", async () => undefined);
    expect(logged).toEqual([
        {
            level: "warn",
            fields: { id: "omen", detail: "its disk has 9 GB free" },
            line: "runners: this runner's disk has no room for the Nix packages its profile lacks",
        },
    ]);
});

test("a changed declaration goes to every connected runner once, and other changes send nothing", async () => {
    const root = scratch();
    await writeNixDeclaration(root, [file("packages.nix", packagesText("fd"))]);
    const taking = answering(async () => ({ state: "current" }));
    const { services } = parentOf(root, { a: taking, b: taking, away: undefined });
    const pushed: string[] = [];
    const changed = nixDeclarationFollower(services, async (_services, id) => void pushed.push(id));
    changed(["src/main.ts", ".intentic/config/nixpkgs.txt"]);
    changed([".intentic/config/nix/packages.nix"]);
    await waitFor(() => expect(pushed).toEqual(["a", "b"]));
    // A batch that names nothing might hold it, and does not here.
    changed([]);
    // Changing flake.lock or keep-in-image.json alone sends nothing.
    writeFileSync(join(root, ".intentic/config/nix/flake.lock"), `{"locked":"other"}`);
    changed([".intentic/config/nix/flake.lock"]);
    writeFileSync(join(root, ".intentic/config/nix/keep-in-image.json"), `{"fd":"stay"}`);
    changed([".intentic/config/nix/keep-in-image.json"]);
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(pushed).toHaveLength(2);
    writeFileSync(nixPackagesPath(root), packagesText("fd", "jq"));
    changed([".intentic/config/nix/packages.nix"]);
    await waitFor(() => expect(pushed).toHaveLength(4));
    // Editing a custom expression without changing marker attrs pushes again.
    writeFileSync(nixPackagesPath(root), `${packagesText("fd", "jq")}# custom\n`);
    changed([".intentic/config/nix/packages.nix"]);
    await waitFor(() => expect(pushed).toHaveLength(6));
});
