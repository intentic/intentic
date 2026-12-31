# Set what agents may do without asking

Choose which steps an agent takes on its own and which wait for your yes.

1. Open **Sandbox ▸ Privacy & safety ▸ Guardrails** (owner or Full access).
2. Pick **Comfort** or **Secure**.
3. To change single steps, switch the page to **Advanced** and give that row its own answer.
4. Answer what waits on the card in the conversation. Its agent stands in **Attention** on the Agents board.

| | Comfort (default) | Secure |
| --- | --- | --- |
| Most guarded steps | Run | Ask |
| Acting as you (messages, posts) | Runs | Queues |
| Questions while you are away | Agent goes on with its own pick | Saved for you |
| Risky steps after outside content | Queue | Ask |

The four answers:

- **Allow**: the step runs.
- **Queue**: it waits on a card while the agent carries on.
- **Ask**: the agent stops until you answer.
- **Never**: it is refused.

## Good to know

- "Outside content" means a web page, an e-mail or a stranger's message the agent has read. It can carry instructions you never gave.
- One computer can skip that wait: open its card, switch to **Advanced**, and set **A command here** to **Allow**. Agents then delete files there without asking, even after outside content.
- Some steps ask under any setting, such as wiping a disk or a whole home folder, or a sign-in only you can do.
- Commands are a case of their own. Comfort does not check them before they run. Secure has a model check risky ones against your safety policy, and asks you only about the doubtful ones.
- Comfort still queues a payment above your limit.
- Agents can do most of what your buttons do: apply work, add a runner, update an extension, create a sandbox. **An agent managing the sandbox** says whether they ask first. Pairing a device, moving a sandbox and deleting permanently always ask.
- Agents work without asking before each step. Guardrails still hold.
- Only people change guardrails. An agent can ask you to, on a card.
