import type { HubTab } from "./hubNav";
import { hubNewsElsewhere } from "./hubNav";

// The one mark a narrow pane's section switcher carries for the rows it folds away: the rail shows every row's chip, the
// switcher only the open one's, so news behind a closed row must still reach the reader without opening it.

const row = (slug: string, badge?: HubTab[`badge`]): HubTab => ({ slug, label: slug, icon: `info-circle`, badge });

describe(`hubNewsElsewhere`, () => {
    it(`says nothing when no other row has news`, () => {
        expect(hubNewsElsewhere([row(`overview`), row(`usage`)], `overview`)).toBeUndefined();
    });

    // The open row's chip is on the switcher itself; repeating it as a mark would say it twice.
    it(`leaves out the open row's own news`, () => {
        expect(hubNewsElsewhere([row(`overview`), row(`secrets`, { count: 1 })], `secrets`)).toBeUndefined();
    });

    it(`reads an unset tone as the resting count`, () => {
        expect(hubNewsElsewhere([row(`overview`), row(`secrets`, { count: 1 })], `overview`)).toEqual({ tone: `info` });
    });

    it(`wears the most pressing tone among the other rows`, () => {
        const rows = [row(`overview`), row(`models`, { count: 1, tone: `warning` }), row(`extensions`, { mark: `x`, tone: `danger` }), row(`secrets`, { count: 2 })];
        expect(hubNewsElsewhere(rows, `overview`)).toEqual({ tone: `danger` });
    });

    it(`raises nothing for an inventory`, () => {
        expect(hubNewsElsewhere([row(`overview`), row(`devices`, { count: 3, tone: `neutral` })], `overview`)).toBeUndefined();
    });

    it(`tells a run in flight when nothing is owed`, () => {
        expect(hubNewsElsewhere([row(`overview`), row(`environment`, { running: `Rebuilding` })], `overview`)).toEqual({ running: `Rebuilding` });
    });

    it(`puts what is owed before a run`, () => {
        const rows = [row(`overview`), row(`environment`, { running: `Rebuilding` }), row(`secrets`, { count: 1 })];
        expect(hubNewsElsewhere(rows, `overview`)).toEqual({ tone: `info` });
    });
});
