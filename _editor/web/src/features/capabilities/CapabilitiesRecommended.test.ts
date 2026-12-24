// Pins that a recommendation carries the evidence read to make it, and that scan-known answers (e.g. an instance
// url) are pre-filled.
import "@intentic/testing/dom";
import { waitFor } from "@intentic/testing/bun";
import type { CapabilityRecommendation } from "@intentic/sandbox-contract/schemas/capabilities";
import { type App, nextTick } from "vue";
import { linkOf } from "../../lib/routes/links";
import { buttonSaying, capabilitiesPage, contributing } from "../../testing/capabilitiesPage";

// The real tooltip shows a popover on hover; this one parks its card on the element, as JSON read by substring.
const parkedTooltip = (app: App): void => {
    app.directive(`tooltip`, { mounted: (node: HTMLElement, binding) => (node.dataset[`tooltip`] = JSON.stringify(binding.value)) });
};

const page = await capabilitiesPage({
    // The instance url is the field the scan can answer.
    enabled: [
        contributing({
            id: `gitlab`,
            kind: `cli`,
            name: `GitLab`,
            category: `code`,
            fields: [
                { key: `url`, label: `Instance URL`, default: `https://gitlab.com` },
                { key: `token`, label: `Access token`, secret: true },
            ],
        }),
    ],
    plugins: [parkedTooltip],
});

const gitlab: CapabilityRecommendation = {
    entry: `gitlab`,
    evidence: `api/.gitlab-ci.yml → git.acme.dev`,
    reason: `your repositories are hosted on your own GitLab`,
    prefill: { url: `https://git.acme.dev` },
};
const docker: CapabilityRecommendation = {
    entry: `docker`,
    evidence: `api/docker-compose.yml`,
    reason: `your workspace has a compose stack to run`,
    prefill: {},
};

it(`offers the whole set as one thing to do, and says what each one was read off`, async () => {
    page.recommendations.value = [gitlab, docker];
    const el = page.open(``);

    expect(el.textContent).toContain(`2 connections your workspace asks for`);
    // Badged entry carries both the claim and its evidence, in the tooltip rather than two extra lines of entry height.
    const badge = el.querySelector(`[data-tooltip*="your repositories are hosted on your own GitLab"]`);
    expect(badge?.getAttribute(`data-tooltip`)).toContain(`api/.gitlab-ci.yml → git.acme.dev`);

    buttonSaying(el, `Set them up`)!.click();
    await nextTick();
    // Into the first entry with the walk running, so the form knows it's a step, not a lone visit.
    expect(linkOf(page.push.mock.calls.at(-1)?.[0])).toMatchObject({
        page: `capabilities`,
        params: { entry: `gitlab` },
        query: { setup: `recommended` },
    });
});

it(`fills in what the scan could read, and leaves the credential to the user`, async () => {
    page.recommendations.value = [gitlab, docker];
    const el = page.open(`gitlab`, { setup: `recommended` });
    await nextTick();

    // Claim and evidence file print in full above the form, before anything is connected.
    expect(el.textContent).toContain(`your repositories are hosted on your own GitLab`);
    expect(el.textContent).toContain(`api/.gitlab-ci.yml → git.acme.dev`);

    const inputs = [...el.querySelectorAll(`input`)];
    // Pre-filled with the scan's instance, not the entry's gitlab.com default.
    expect(inputs.some((input) => input.value === `https://git.acme.dev`)).toBe(true);
    // Credential is the one thing this flow won't fill in for the user.
    expect(inputs.filter((input) => input.type === `password`).every((input) => input.value === ``)).toBe(true);
    expect(el.textContent).toContain(`2 left`);
});

it(`takes "not needed" as an answer and moves on rather than asking again`, async () => {
    page.recommendations.value = [gitlab, docker];
    page.push.mockClear();
    const el = page.open(`gitlab`, { setup: `recommended` });
    await nextTick();

    buttonSaying(el, `Not needed`)!.click();
    await waitFor(() => expect(page.dismiss).toHaveBeenCalledWith(`gitlab`));
    // Moves straight to the next queued entry, not back to the grid.
    await waitFor(() => expect(page.push.mock.calls.map(([to]) => linkOf(to)?.params[`entry`])).toContain(`docker`));
});
