import { type RefreshTokenDaemon, storeRefreshToken } from "./refresh-token.js";

const write = { id: "office-mail", binding: { tenantId: "t" }, previous: "old", refreshToken: "new" };

test("an extension stores through its typed client, and only a rotation may be superseded", async () => {
    const calls: unknown[] = [];
    const apiAnswering = (failure?: { status: number }): RefreshTokenDaemon => ({
        daemon: {
            rpc: {
                capabilities: {
                    oauthToken: async (input) => {
                        calls.push(input);
                        if (failure !== undefined) {
                            throw Object.assign(new Error("refused"), failure);
                        }
                        return { ok: true } as const;
                    },
                },
            },
        },
    });
    expect(await storeRefreshToken(apiAnswering(), write)).toBe("stored");
    expect(calls[0]).toEqual({ ...write, login: false });
    expect(await storeRefreshToken(apiAnswering({ status: 409 }), write)).toBe("superseded");
    await expect(storeRefreshToken(apiAnswering({ status: 403 }), write)).rejects.toThrow("refused");
});
