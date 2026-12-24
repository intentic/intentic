// Mounts the Extension tile and pins a version by typing only a repository URL. The commit sha is the one thing an
// install must have and the one thing nobody can recall, so this is the affordance worth holding still.
import "@intentic/testing/dom";
import type { RemoteRefs } from "@intentic/sandbox-contract/schemas/git/remote-refs";
import { VAULTED } from "@intentic/sandbox-contract/policy/capability-secrets";
import { waitFor } from "@intentic/testing/bun";
import { nextTick } from "vue";
import { buttonSaying, capabilitiesPage, submit, type } from "../../testing/capabilitiesPage";

const page = await capabilitiesPage();

const HEAD = `a1b2c3d4e5f60718293a4b5c6d7e8f9012345678`;
const RELEASE = `0f1e2d3c4b5a69788796a5b4c3d2e1f098765432`;
const OLD = `9999999999999999999999999999999999999999`;

const OFFERED: RemoteRefs = {
    defaultBranch: `main`,
    refs: [
        { name: `main`, kind: `branch`, sha: HEAD },
        { name: `next`, kind: `branch`, sha: OLD },
        { name: `v1.4.0`, kind: `tag`, sha: RELEASE },
    ],
};

// `secrets` is how the daemon says a credential is stored but withheld: the form has a token it was never shown.
const start = (editing?: { id: string; ref: string; url: string; secrets?: string[] }): HTMLElement => {
    page.capabilities.value =
        editing === undefined
            ? []
            : [{ id: editing.id, kind: `extension`, status: { state: `active` }, config: { url: editing.url, ref: editing.ref }, secrets: editing.secrets ?? [] }];
    page.add.mockClear();
    page.readRemoteRefs.mockReset();
    page.readRemoteRefs.mockResolvedValue(OFFERED);
    return page.open(`extension`, editing === undefined ? {} : { edit: editing.id });
};

const boxFor = (el: HTMLElement, label: string): HTMLInputElement =>
    [...el.querySelectorAll(`label`)].find((row) => row.textContent?.includes(label))!.querySelector(`input`)!;

const versionRow = (el: HTMLElement): HTMLElement => [...el.querySelectorAll(`label`)].find((row) => row.textContent?.includes(`Version`))!;

// The field settles before it asks, so a URL is one read rather than one per keystroke; every wait here is for that.
const settled = async (): Promise<void> => {
    await waitFor(() => expect(page.readRemoteRefs).toHaveBeenCalledTimes(1), { timeout: 3_000 });
    await waitFor(() => expect(versionRow(document.body).querySelector(`button`)).not.toBeNull(), { timeout: 3_000 });
};

const submitForm = async (el: HTMLElement): Promise<void> => {
    submit(el);
    await waitFor(() => expect(page.add).toHaveBeenCalledTimes(1));
};

it(`asks the repository what it offers and pins the default branch's commit, with nothing typed but the URL`, async () => {
    const el = start();

    // Before a URL there is nothing to resolve, so the field says where the answer comes from rather than demanding one.
    expect(versionRow(el).textContent).toContain(`Add the repository above`);

    await type(boxFor(el, `Git URL`), `https://github.com/owner/extension`);
    await settled();

    expect(page.readRemoteRefs).toHaveBeenCalledWith(`https://github.com/owner/extension`, undefined, undefined);
    // The picker shows the version, the summary shows the commit it resolved to: the reader sees both halves.
    expect(versionRow(el).textContent).toContain(`main`);
    expect(versionRow(el).textContent).toContain(HEAD.slice(0, 7));

    await submitForm(el);
    // What is stored is still the full commit, which is the whole point: the pin did not become a branch name.
    expect(page.add.mock.calls[0]?.[0].config).toMatchObject({ url: `https://github.com/owner/extension`, ref: HEAD });
});

it(`sends the token with the read, so a private repository answers on the form instead of at install time`, async () => {
    const el = start();

    await type(boxFor(el, `Git URL`), `https://github.com/owner/private`);
    // A token typed on the card is an override of the GitHub or GitLab connection it would borrow: it sits under Advanced.
    buttonSaying(el, `Advanced`)!.click();
    await nextTick();
    await type(boxFor(el, `Access token`), `ghp_secret`);
    await waitFor(() => expect(page.readRemoteRefs).toHaveBeenCalledWith(`https://github.com/owner/private`, `ghp_secret`, undefined), { timeout: 3_000 });
});

it(`drops a slow answer about a repository typed over since, rather than pinning its commit to the next one`, async () => {
    const el = start();
    const slow = Promise.withResolvers<RemoteRefs>();
    const theirs: RemoteRefs = { defaultBranch: `main`, refs: [{ name: `main`, kind: `branch`, sha: RELEASE }] };
    page.readRemoteRefs.mockImplementation(async (url) => (url.endsWith(`/first`) ? slow.promise : theirs));
    await type(boxFor(el, `Git URL`), `https://github.com/owner/first`);
    await waitFor(() => expect(page.readRemoteRefs).toHaveBeenCalledTimes(1), { timeout: 3_000 });

    await type(boxFor(el, `Git URL`), `https://github.com/owner/second`);
    slow.resolve(OFFERED);
    await waitFor(() => expect(page.readRemoteRefs).toHaveBeenCalledTimes(2), { timeout: 3_000 });
    await waitFor(() => expect(versionRow(el).textContent).toContain(RELEASE.slice(0, 7)), { timeout: 3_000 });

    await submitForm(el);
    expect(page.add.mock.calls[0]?.[0].config).toMatchObject({ url: `https://github.com/owner/second`, ref: RELEASE });
});

it(`opening an install pinned to a commit the repository no longer names keeps that commit`, async () => {
    const el = start({ id: `ext`, ref: OLD, url: `https://github.com/owner/extension` });
    await waitFor(() => expect(page.readRemoteRefs).toHaveBeenCalledWith(`https://github.com/owner/extension`, undefined, `ext`), { timeout: 3_000 });
    await nextTick();

    // `next` happens to sit on that commit here, so the picker names it rather than pretending it is unknown.
    await waitFor(() => expect(versionRow(el).textContent).toContain(`next`), { timeout: 3_000 });

    await submitForm(el);
    expect(page.add.mock.calls[0]?.[0].config).toMatchObject({ ref: OLD });
});

// Otherwise editing a private repo's install would be the one case the picker can never answer: the form holds the
// token's marker, never the token.
it(`editing a private install keeps its stored token, sending the marker and the connection to resolve it against`, async () => {
    start({ id: `ext`, ref: OLD, url: `https://github.com/owner/private`, secrets: [`token`] });

    await waitFor(() => expect(page.readRemoteRefs).toHaveBeenCalledWith(`https://github.com/owner/private`, VAULTED, `ext`), { timeout: 3_000 });
});
