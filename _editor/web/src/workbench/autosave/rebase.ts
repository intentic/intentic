// An open editor's draft moved onto the stored record: the rule is pure and lives in @intentic/extension-api (rebase.ts
// there) since 2.76.0, so an extension's editor moves its draft by the same one as the roles, areas and access pages.
// Each write also names the revision its base was stored at, and one the daemon finds stale is moved onto the copy it
// answers with and sent again (revisionWrite.ts); `clashedFields` names the reader's changes that replaced one made
// elsewhere, the one change that is said.
export { clashedFields, rebasedDraft, sameDraft } from "@intentic/extension-api";
