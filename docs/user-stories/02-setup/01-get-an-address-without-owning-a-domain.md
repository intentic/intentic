# Get an address for a sandbox I never had to name

As someone who has just signed in and owns no infrastructure, I want the product to hand me a working address for a machine I have not started yet, so that "pick a name, then find a domain and a tunnel" is not the first thing standing between me and a workspace.

Setup opens as a numbered spine, and step one is already done when I get there: the sandbox exists, under a name it chose for me. That is not a decision taken away, a name only tells sandboxes apart in the switcher, and my first one has nothing to be told apart from, and it stays mine to change, from that same card, at any point, without holding anything up.

Step two is where most products would ask for a Cloudflare account. This one does not: it prepares a domain under its own zone and shows me the hostname it just provisioned, read-only, because there is no decision left for me in it.

## Acceptance criteria

- [ ] Setup opens outside the workspace, titled for the task, with numbered steps and a promise line about what is coming
- [ ] Step one asks for nothing: the sandbox is created on arrival, the step reads as done, and it carries the name it was given
- [ ] A first sandbox is named `workspace`, and a later one counts up rather than colliding with a name the account already holds
- [ ] Arriving with a sandbox I started setting up earlier resumes that one instead of creating another
- [ ] Renaming from step one is one action, keeps what I typed, and leaves the rest of setup exactly where it was
- [ ] A sandbox that could not be created says so and offers to try again, rather than falling back to a form
- [ ] Step two defaults to an address provided by intentic and shows the resulting hostname, with no Cloudflare account asked for
- [ ] A step already satisfied reads as done, so the spine says where I am without my counting
- [ ] A domain of my own is never asked for here; I can add one later, once the sandbox runs
