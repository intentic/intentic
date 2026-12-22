import { type BudgetAccount, project } from "./budget.js";
import { budgetWait } from "./budget-words.js";

// What a held child's row draws: each account's deciding window, and the agents it takes at once only where that is what
// holds the child back.
const NOW = Date.parse("2026-12-22T12:00:00Z");
const HOUR = 3_600_000;
const child = { tokensPerHour: 1_000_000, hours: 1 };
const account = (id: string, window: Partial<BudgetAccount["windows"][number]>, running: number): BudgetAccount => ({
    id,
    label: `${id}@example.com`,
    windows: [{ id: "w", leftPoints: 50, tokensPerPoint: 100_000, ...window }],
    load: Array.from({ length: running }, () => child),
});
const wait = (...accounts: BudgetAccount[]) => budgetWait({ go: false, projections: accounts.map((each) => project(each, child, 3)) }, NOW);

test("an account nearly out says what is left and when it reopens, one at its most agents says that", () => {
    expect(wait(account("low", { leftPoints: 7.2, resetsInHours: 137 }, 2), account("busy", { leftPoints: 75, resetsInHours: 4, maxAgents: 2 }, 2))).toEqual({
        on: "allowance",
        accounts: [
            { name: "low@example.com", leftPercent: 7, reopensAt: NOW + 137 * HOUR, running: 2 },
            { name: "busy@example.com", leftPercent: 75, reopensAt: NOW + 4 * HOUR, running: 2, most: 2 },
        ],
    });
});

test("beside an account a sibling is still measuring, the rest are still drawn; every one being measured, the child follows those", () => {
    const measured = { ...account("new", {}, 1), probedBy: "sub-a" };
    expect(wait(measured, account("low", { leftPoints: 5 }, 1))).toMatchObject({ on: "allowance", accounts: [{ name: "new@example.com" }, { name: "low@example.com" }] });
    expect(wait(measured)).toEqual({ on: "siblings", ids: ["sub-a"] });
});
