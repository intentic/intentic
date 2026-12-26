import { rpcQuery } from "../../../client/sandbox/rpcQuery";

/** The programs with a window installed in every place (GET /apps), as the Apps view reads them and as whatever has them
 *  in hand before it opens does (core-views/coreViews.ts). In memory only: it is a catalog and every computer's programs
 *  with their icons, and what runs where is out of date by a reload. */
export const nativeAppsQuery = () => rpcQuery(`nativeApps.state`, undefined, { unpersisted: true });
