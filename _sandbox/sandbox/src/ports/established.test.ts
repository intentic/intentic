import { anyConnected } from "./established.js";

// Two rows of /proc/net/tcp as the kernel writes them: a listener on 4321 (st 0A) and a browser's connection to it (01).
const TABLE = `  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode
   0: 00000000:10E1 00000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 123 1 0000000000000000 100 0 0 10 0
   1: 0100007F:10E1 0100007F:D2F0 01 00000000:00000000 00:00000000 00000000     0        0 124 1 0000000000000000 20 4 30 10 -1
   2: 0100007F:D2F0 0100007F:10E1 01 00000000:00000000 00:00000000 00000000     0        0 125 1 0000000000000000 20 4 30 10 -1`;

// The table for IPv4, and a failure to read the IPv6 one.
const reading =
    (code: string) =>
    (path: string): Promise<string> =>
        path.endsWith("tcp") ? Promise.resolve(TABLE) : Promise.reject(Object.assign(new Error(code), { code }));

test("a port is in use while a connection to it is open, on either side, and a missing table counts as none", async () => {
    const read = reading("ENOENT");
    // 4321 is the server's side of the connection, 54000 the client's.
    expect(await anyConnected([{ port: 4321 }], read)).toBe(true);
    expect(await anyConnected([{ port: 54000 }], read)).toBe(true);
    expect(await anyConnected([{ port: 5173 }], read)).toBe(false);
});

test("a port only listened on is not in use", async () => {
    const listener = TABLE.split("\n").slice(0, 2).join("\n");
    expect(await anyConnected([{ port: 4321 }], async () => listener)).toBe(false);
});

test("a table that is there but cannot be read is no answer, not a quiet one", async () => {
    await expect(anyConnected([{ port: 5173 }], reading("EACCES"))).rejects.toThrow("EACCES");
});

test("a connection in the other address family cannot keep an unrelated app awake", async () => {
    expect(await anyConnected([{ port: 4321, host: "::1" }], reading("ENOENT"))).toBe(false);
    const ipv6 = async (path: string) => (path.endsWith("tcp6") ? TABLE : "");
    expect(await anyConnected([{ port: 4321, host: "::1" }], ipv6)).toBe(true);
    expect(await anyConnected([{ port: 4321, host: "127.0.0.1" }], ipv6)).toBe(false);
});

test("a missing primary table cannot establish idleness", async () => {
    await expect(
        anyConnected([{ port: 4321 }], async () => {
            throw Object.assign(new Error("missing"), { code: "ENOENT" });
        }),
    ).rejects.toThrow("missing");
});
