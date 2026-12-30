import { findingsContract } from "@intentic/sandbox-contract/contracts/findings.contract";
import { implement } from "@orpc/server";
import type { OrpcContext } from "../../app-env.js";
import type { FindingsSlice } from "./findings-slice.js";

export const createFindingsRoutes = ({ findings }: FindingsSlice) => {
    const i = implement(findingsContract).$context<OrpcContext>();
    return {
        list: i.list.handler(() => findings.view()),
        time: i.time.handler(({ input }) => findings.time(input)),
        leave: i.leave.handler(({ input: { id, left } }) => findings.leave(id, left)),
        now: i.now.handler(() => findings.startNow()),
    };
};
