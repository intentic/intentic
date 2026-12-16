import { RemoteOpenTerminalInputSchema } from "./remote-access.js";

const terminal = { device: "rog", cols: 120, rows: 32 };

test("a terminal chooses either a host shell or a Docker container", () => {
    for (const target of [{}, { shell: "pwsh" }, { container: "Api_1.dev-2" }, { container: "0" }, { container: "x".repeat(255) }]) {
        const input = { ...terminal, ...target };
        expect(RemoteOpenTerminalInputSchema.parse(input)).toEqual(input);
    }
    expect(RemoteOpenTerminalInputSchema.safeParse({ ...terminal, container: "web", shell: "sh" }).success).toBe(false);
});

test("only a container name can be handed to Docker", () => {
    for (const container of ["", "-it", ".web", "_web", "one two", "one/two", "web;id", "web\n", "x".repeat(256)]) {
        expect(RemoteOpenTerminalInputSchema.safeParse({ ...terminal, container }).success).toBe(false);
    }
});
