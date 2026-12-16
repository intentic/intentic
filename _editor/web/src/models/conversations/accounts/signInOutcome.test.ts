import "@intentic/testing/dom";
import { SANDBOX_SELF_ACCESS } from "../../../lib/queryKeys";
import { queryClient } from "../../../lib/queryPersistence";
import { holdModelsView, landSignIn } from "../run/signInOutcome";

test(`a chat sign-in refreshes the member's access even after Models closes`, () => {
    const leave = holdModelsView();
    leave();
    const key = SANDBOX_SELF_ACCESS.of();
    queryClient.setQueryData(key, {});
    landSignIn(`claude`);
    expect(queryClient.getQueryState(key)?.isInvalidated).toBe(true);
    queryClient.removeQueries({ queryKey: key });
});
