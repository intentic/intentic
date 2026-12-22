import { nixCleanChore } from "./nix-clean-chore.js";

const watched = (present: boolean, answer = { code: 0, said: "Generation 7 is the only one kept; 9 store paths deleted, 1.5 GiB freed." }) => {
    const lines: string[] = [];
    const ran: string[] = [];
    const chore = nixCleanChore({
        workspaceRoot: "/w",
        logger: { info: (...args: unknown[]) => void lines.push(`info ${String(args[1])}`), warn: (...args: unknown[]) => void lines.push(`warn ${String(args[1])}`) },
        present: async () => present,
        clean: async (root) => {
            ran.push(root);
            return answer;
        },
    });
    return { chore, lines, ran };
};

test("a sandbox with a profile has its store cleaned, and one without runs nothing", async () => {
    const profiled = watched(true);
    await profiled.chore.run();
    expect(profiled).toMatchObject({ ran: ["/w"], lines: ["info storage: cleaned the Nix store"] });
    const without = watched(false);
    await without.chore.run();
    expect(without).toMatchObject({ ran: [], lines: [] });
});

test("a clean that stopped is a warning, never a throw that would only be logged as a broken chore", async () => {
    const stopped = watched(true, { code: 2, said: "environment nix: nix-store --gc failed" });
    await stopped.chore.run();
    expect(stopped.lines).toEqual(["warn storage: could not clean the Nix store"]);
});
