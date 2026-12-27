import type { CopyItem } from "@intentic/sandbox-contract/schemas/sandbox-copies";
import { plansThatGo } from "./planElsewhere";

const item = (id: string, more: Partial<CopyItem>): CopyItem => ({ id, kind: `ai-account`, name: id, state: `new`, ...more }) as CopyItem;

it(`takes the AI accounts that work here as they arrive, and nothing else`, () => {
    const items = [item(`cursor`, {}), item(`claude`, { signInAgain: true }), item(`zai`, { state: `same` }), item(`discord`, { kind: `app` })];
    expect(plansThatGo(items).map((one) => one.id)).toEqual([`cursor`]);
});
