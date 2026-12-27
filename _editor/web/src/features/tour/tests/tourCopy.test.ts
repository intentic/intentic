import { adoptSandboxMode } from "../../../app/useAudience";
import { stepWords, tourWords } from "../tourCopy";

it(`says to a reader of plain words what a developer reads in git's`, () => {
    adoptSandboxMode(`hands-on`);
    const developer = [stepWords(`work`).line, stepWords(`land`).title, tourWords(`panel.finishedLine`)];
    adoptSandboxMode(`hands-off`);
    const plain = [stepWords(`work`).line, stepWords(`land`).title, tourWords(`panel.finishedLine`)];
    expect(plain.join(` `)).not.toMatch(/\b(clone|repository|land|landed|workspace|branch)\b/i);
    expect(plain.every((words, at) => words !== developer[at])).toBe(true);
    // One said alike to both.
    expect(tourWords(`steps.agent.title`)).toBe(`Start your first agent`);
});
