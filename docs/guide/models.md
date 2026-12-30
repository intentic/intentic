# Choose a model

Connect the AI plans you already pay for, or a model you run yourself, and pick which one does each job.

1. Open **Sandbox ▸ Models**, pick a provider and sign in (or paste its key).
2. Press the model button in the message box and pick account, engine and model. A new chat [takes several](parallel-agents.md).
3. For work you do not start yourself, open **Sandbox ▸ Agent ▸ Jobs** (switch the page to **Advanced**). Each rung of the **Model ladder** is a list of models, tried top to bottom. Drag a job or a role onto a rung.

| Provider | Engines, default first |
| --- | --- |
| Claude Code | Claude Code |
| Codex | Codex, Claude Code, OpenCode |
| Grok | OpenCode, Grok Build, Claude Code, Codex |
| Kimi Code | Claude Code, Kimi CLI, Codex, OpenCode |
| Google | OpenCode |
| Z.ai | Claude Code, Codex, OpenCode |
| Meta | Muse Code |
| Cursor, Devin | Their own agent |

The engine is the program that drives the model. The same model behaves differently under each.

Cursor is now sold as Grok Build. Its sign-in, its models and its existing keys are still under **Cursor** here.

## Your own model

On **Sandbox ▸ Models**, **Local models** runs one on the sandbox's processor, or connects Ollama or LM Studio on its machine, which can use a graphics card. For any other OpenAI-compatible model server, add a **Model endpoint**.

**Quick decisions** there is a decision model: a small one for choices such as [where a download goes](downloads.md).

## Speech and pictures

Dictation and spoken replies run on the sandbox. **Local models ▸ Memory and downloads** (**Advanced**) lists those models and deletes their downloads. For a provider's model, connect OpenRouter or another OpenAI-compatible model server and pick it under **Sandbox ▸ Agent ▸ Tools ▸ Speech providers** (**Advanced**). Names of [roles](roles.md) are always heard on the sandbox.

An image model on such a connection draws for your agents once it is on the **Images** job's rung.

## Good to know

- A turn spends your provider's allowance. [When it runs out](chat-resources.md), the conversation waits for you unless you set it to go on. **Sandbox ▸ Records ▸ Usage** shows what each account, model and job spent.
- Some routes are against a vendor's terms, such as Google sign-in under OpenCode, and can get an account suspended. The picker marks them.
- A small or local model gets a shorter prompt and fewer tools. Below 32,000 tokens of context it is refused.
- **Low**, **Medium** and **High** rungs follow your connected accounts until you edit them.
