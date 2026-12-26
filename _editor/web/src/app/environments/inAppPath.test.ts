import { inAppPath, sameOriginPath } from "./inAppPath";

const ORIGIN = `https://app.example`;

// What a browser would resolve to another host, an absolute URL (even on this origin) and a relative path are refused.
it.each([
    [`/?sandbox=sbx&conversation=a1`, `/?sandbox=sbx&conversation=a1`],
    [`/agents/picked#changes`, `/agents/picked#changes`],
    ...[`//evil.example`, `/\\evil.example`, `/\\/evil.example`, `/\t/evil.example`, `${ORIGIN}/agents`, `javascript:alert(1)`, `agents`, ``].map(
        (target) => [target, undefined] as const,
    ),
])(`%j is the in-app path %j`, (target, path) => {
    expect(inAppPath(target, ORIGIN)).toBe(path);
});

it(`reads an already-resolved URL by its origin`, () => {
    expect(sameOriginPath(new URL(`${ORIGIN}/agents?x=1`), ORIGIN)).toBe(`/agents?x=1`);
    expect(sameOriginPath(new URL(`https://evil.example/agents`), ORIGIN)).toBeUndefined();
});
