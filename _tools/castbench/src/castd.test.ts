import { mintMediaToken } from "./castd.js";

it("mints the token castd's src/token.blood checks, matching its test vector", () => {
    expect(mintMediaToken(Buffer.from("castd-test-key"), "browser-own", 1_893_456_000_000, false)).toBe(
        "eyJzIjoiYnJvd3Nlci1vd24iLCJleHAiOjE4OTM0NTYwMDAwMDAsInJvIjpmYWxzZX0.YKTUvxiTZMF1qntsiKCawvxUDDzjYqLIgo9u7ovM2yU",
    );
});
