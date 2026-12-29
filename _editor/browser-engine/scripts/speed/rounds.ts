// THE ORDER OF THE RUNS. Each round has a run of both sides, one right after the other, and the one that goes first is the
// other one in the next round (A B B A A B B A…). A computer that grows slower or faster meanwhile does so to both sides alike.
export type Name = "a" | "b";

export const orderOf = (round: number): readonly [Name, Name] => (round % 2 === 0 ? ["a", "b"] : ["b", "a"]);
