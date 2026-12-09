# MCP evaluations

Thirty-five scenarios of the kind an agent gets ("move what is blocked to urgent and tell its owner",
"take the next task of my queue and leave it in review with a comment", "create three tasks to
prepare the demo"), in `scenarios.json`. Each one has a prompt, the state it starts from
(`setup`, MCP calls), a fixed script (`steps`) and the state it must end in (`expect`).

## Two ways to use them

1. **Scripted, no model, in `pnpm test`.** `apps/server/src/mcp/scenarios.test.ts` boots the real
   server, seeds each scenario, plays the script through the real MCP endpoint, checks the final
   state and checks that every answer weighs at most 4,000 tokens (measured as characters / 4,
   no tokenizer dependency). It proves each scenario can be solved with the tools as they are.
2. **Against real models, by hand.** `node mcp-evals/run.mjs` lets a model solve the same
   prompts with the same tools and reports tool choice, parameters (final state) and number of
   calls. It costs money, so it never runs in CI or in `pnpm test`; without a key it prints why
   and exits 0.

## Running it against a real model

Use a **throwaway** Ocicat (a scratch data directory), never your real one: the scenarios create
and change tasks. Prepare it once:

- a project with key `OPN` and the default statuses (`To do`, `In progress`, `In review`,
  `Done`, `Canceled`; English workspace);
- workspace labels `bug`, `ui` and `blocked`;
- a second member whose name is `Bea`;
- a text custom field `Client` and a task template `Bug` (type bug, no subtasks) in `OPN`
  (s25 opens a bug from the template and sets the customer);
- at least one unread notice for the token's person, for example a task that Bea assigned to them
  (s26 reads the inbox and marks it all as read; the file says how many in `requires.unreadNotices`);
- a token with scope `write` for the other person (Settings, Agents and MCP).

Scenario s23 creates the label `ux-review`: a second run on the same instance needs it deleted first.
Scenarios s30 to s34 plan cycles and milestones: s30 and s33 create a cycle that starts today, s31 a named cycle in 2099,
s32 the milestone `Launch` and s34 the milestone `Beta s34`; a second run needs those cycles and milestones deleted from the web first.
Scenario s35 reads a task with a pull request linked from GitHub. Its setup has a `github_pr` step (no MCP tool
creates links): the harness sends a signed `pull_request` event, as GitHub would, to the events address of a GitHub
integration of the throwaway Ocicat. Connect one in Settings, Integrations, GitHub (any name), and give the address and
the secret to the command with `OCICAT_EVAL_GITHUB_URL` and `OCICAT_EVAL_GITHUB_SECRET`; without them s35 is skipped and
the command says so. The scripted test creates that integration itself. Opening the pull request moves the task if the
integration moves tasks on open (the default); the scenario only checks the link.
Scenarios s28 and s29 attach small text files (`import.log`, `notas.txt`) to their own tasks, and s26 leaves the
inbox empty, so a second run needs a new unread notice.

The scripted test (`scenarios.test.ts`) asserts that the file has exactly 36 scenarios with unique ids, that
together they use every MCP tool except the conditional `delete_issue`, and, for each one, that the script
reaches the expected state. Adding a tool or a scenario means updating that count. `expect` can check a task
(`status`, `labels`, `comments`, `attachments`, `fields`, ...), the tasks created (`created`), the answer
(`answer`) and, for s26, the unread notices at the end (`inbox: { "unread": 0 }`).

Then:

```sh
ANTHROPIC_API_KEY=... \
OCICAT_EVAL_URL=http://127.0.0.1:8790 \
OCICAT_EVAL_TOKEN=ocicat_pat_... \
node mcp-evals/run.mjs
```

| Variable                                     | Meaning                                                                             |
| -------------------------------------------- | ----------------------------------------------------------------------------------- |
| `ANTHROPIC_API_KEY` or `OCICAT_EVAL_API_KEY` | The model key. Missing: the run is skipped (exit 0).                                |
| `OCICAT_EVAL_URL`                            | Origin of the throwaway Ocicat (the harness adds `/mcp`).                           |
| `OCICAT_EVAL_TOKEN`                          | A `write` token of that instance.                                                   |
| `OCICAT_EVAL_GITHUB_URL`                     | Events address of a GitHub integration of that instance (s35 only).                 |
| `OCICAT_EVAL_GITHUB_SECRET`                  | Its secret (s35 only; blanked out of every log and report).                         |
| `OCICAT_EVAL_MODELS`                         | Comma-separated model ids; default `claude-sonnet-5-5`.                             |
| `OCICAT_EVAL_API_URL`                        | Optional base URL of an Anthropic-compatible API.                                   |
| `OCICAT_EVAL_MAX_TOKENS`                     | Ceiling of input + output tokens for the whole run (all models). Default 3,000,000. |

Options: `--only s01,s05` runs just those scenarios.

Exit code 0 when everything passed (or was skipped), 1 when a scenario failed **or the token
ceiling was reached**, 2 when something is missing. At the ceiling the run stops by itself:
the scenario in progress is stopped and marked failed, the rest is not run, the report is
written with a **Run stopped: token ceiling reached** line, and the exit code is 1.
Secrets (the model key, the Ocicat token, anything shaped like `sk-ant-...` or `ocicat_pat_...`)
are blanked out of the log, the `.md` and the `.json`. The report goes to `mcp-evals/reports/<time>.md` and `.json` (git-ignored).

## What the report measures

- **Tool choice:** every tool of the script was used at least once (extra tools are listed).
- **Parameters:** the final state equals the expected one (the tool calls that the server
  rejected are counted separately, as `Rejected`).
- **Calls:** at most twice the scripted steps plus two.
- **Tokens:** the model's input and output tokens, summed, so you see the real cost.

Every scenario starts from its own tasks, tagged at the start of the title with the scenario, a
run id and the model's index (`[s05-k3f9a-0]`), so two models in one run, or two runs on the
same instance, never share tasks; the system prompt tells the model to ignore every other
task and to tag the ones it creates. The setup uses a different MCP session from the agent's,
so an `undo` of the agent's session never touches the setup.

An API or connection error in one scenario is recorded in the report (`ERROR`) and the run goes
on; the report is always written. A scenario that needs more than twice its scripted steps plus
two tool calls (each parallel call counts) is stopped and marked failed. The two read-only
scenarios (s18, s19) are judged on the model's final answer (the count; projects, labels and
queue) and on not having changed anything.
