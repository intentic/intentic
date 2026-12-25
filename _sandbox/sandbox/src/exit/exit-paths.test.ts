import { exitControlPort, exitInterface, exitProxyPort, exitRouteTable } from "./exit-paths.js";

// Ids whose hashes land on 253, 254 and 255 are among these.
const ids = ["berlin", "osaka", ...Array.from({ length: 3_000 }, (_, index) => `exit${index}`)];

test("an exit's ports are its own ranges', so no control port is ever another's SOCKS port", () => {
    expect(ids.filter((id) => exitProxyPort(id) < 19_000 || exitProxyPort(id) >= 20_000)).toEqual([]);
    expect(ids.filter((id) => exitControlPort(id) < 20_000)).toEqual([]);
});

test("no exit routes through a table Linux keeps for itself", () => {
    // Table 254 is `main`: stopping an exit there would flush the sandbox's own uplink with it.
    expect(ids.filter((id) => [0, 253, 254, 255].includes(exitRouteTable(id)))).toEqual([]);
    expect(new Set(ids.map(exitRouteTable)).size).toBe(new Set(ids.map(exitProxyPort)).size);
});

test("interface names stay inside IFNAMSIZ, apart from a vpn's, and never collide on a shared prefix", () => {
    expect(exitInterface("berlin")).toBe("xberlin");
    const long = ["a-really-long-exit-name-one", "a-really-long-exit-name-two"].map(exitInterface);
    expect(long.map((name) => name.length <= 15 && name.startsWith("x"))).toEqual([true, true]);
    expect(long[0]).not.toBe(long[1]);
});
