import type { Capability } from "@intentic/sandbox-contract/schemas/capabilities";
import { unstubbed } from "@intentic/testing";
import type { Services } from "../../../composition.js";
import { connectedEngines } from "../provider-engines.js";

// Which engines the daily check keeps current (provider-engines.ts): none until something here can run one.

const SHARED = ["claude", "codex", "opencode", "translator"];

interface Connected {
    readonly ready?: boolean;
    readonly packs?: readonly string[];
    readonly cards?: readonly Pick<Capability, "id" | "kind">[];
    readonly runner?: boolean;
}

const services = ({ ready = false, packs = [], cards = [], runner = false }: Connected): Services =>
    unstubbed<Services>("services", {
        runnerParent: runner ? { current: unstubbed("parent", {}) } : {},
        providerModules: [{ id: "claude", ready: async () => ready, packs: async () => packs }] as unknown as Services["providerModules"],
        cliProxy: unstubbed<Services["cliProxy"]>("cliProxy", {}),
        authRoot: "/nonexistent/auth",
        capabilities: unstubbed<Services["capabilities"]>("capabilities", { list: async () => cards as Capability[] }),
    });

const engines = async (connected: Connected): Promise<string[]> => [...(await connectedEngines(services(connected)))].toSorted();

test("nothing connected wants no engine", async () => {
    expect(await engines({})).toEqual([]);
});

test("any account wants the engines every provider can run on, and a vendor's own only with that vendor's account", async () => {
    expect(await engines({ ready: true })).toEqual(SHARED);
    expect(await engines({ ready: true, packs: ["cursor"] })).toEqual(["claude", "codex", "cursor", "opencode", "translator"]);
});

test("a model of the owner's own wants the shared engines too, and a card that brings no model wants none", async () => {
    expect(await engines({ cards: [{ id: "local", kind: "localmodel" }] })).toEqual(SHARED);
    expect(await engines({ cards: [{ id: "docker", kind: "docker" }] })).toEqual([]);
});

test("a runner wants every engine, since the accounts it runs are its parent's", async () => {
    expect(await engines({ runner: true })).toHaveLength(9);
});
