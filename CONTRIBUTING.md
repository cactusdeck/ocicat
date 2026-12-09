# Contributing to Ocicat

Thank you for wanting to help. Bug reports, ideas, documentation, translations and code are all welcome.

## Before you start

- **Questions and bugs.** Open an issue and say what you did, what you expected and what happened. For a bug, add the version (the admin screen shows it) and how you run Ocicat (Docker, platform, SQLite or PostgreSQL).
- **Security.** Do not open a public issue for a vulnerability. Write to support@cactusdeck.com and we will answer there.
- **Big changes.** Open an issue first and tell us what you want to do, so you do not spend a week on something we cannot take. Small fixes can go straight to a pull request.

## The contributor license agreement

Ocicat is open source under the AGPL-3.0, and Cactus Deck also offers it under a commercial license. To be able to do both with your code, **we merge code only from people who have signed the [contributor license agreement](CLA.md)** ([Spanish version](CLA.es.md)). You keep the copyright in what you write.

You sign once, on your first pull request:

1. Open the pull request. A bot comments on it asking you to sign.
2. Read the agreement and post a comment with exactly this text:

   ```
   I have read the CLA Document and I hereby sign the CLA
   ```

3. The bot records your signature, in this repository's own `cla-signatures` branch, and the check turns green. It covers all your contributions, before and after.

If you contribute as part of your job, make sure your employer agrees first. For an agreement signed by your employer, write to support@cactusdeck.com. Issues and comments do not need a signature: only code, documentation and translations that we merge.

## Run it locally

Requirements: Node 22 and pnpm 10.

```sh
pnpm install
pnpm dev     # API server and web dev server together
pnpm test    # unit and integration tests
```

The README lists the rest (end-to-end tests, the size and memory budgets, PostgreSQL).

## Before you open the pull request

Run what the project runs on every change:

```sh
pnpm lint
pnpm typecheck
pnpm test
pnpm test:scripts
pnpm check:private
pnpm check:portable
pnpm check:spanish
```

If you changed something a person can see or the API, also run `pnpm e2e`. Add or change a test with every change: a fix starts with a test that fails, and a feature comes with the tests that pin it.

## How we write things

- **English first.** Code, comments, identifiers, tests, scripts, file names, documentation and commit messages are in English. Spanish is only for the interface (every text the server can send is `{ es, en }`) and for the documents that have an English pair, such as `docs/es/` and `README.es.md`. `pnpm check:spanish` fails when Spanish shows up anywhere else.
- **Documentation in pairs.** A guide in `docs/` has its Spanish pair in `docs/es/` with the same sections and the same commands. The MCP guides are checked against the "Connect an agent" screen: if you change `apps/web/src/features/agents/connect.ts`, update `docs/mcp/` and `docs/es/mcp/` too.
- **Commits.** Conventional, in English: `fix(web): the board keeps its scroll after a move`. One change per commit.
- **Style.** `pnpm lint` runs Biome. Do not reformat files you are not changing.
- **No new dependency without a reason.** Ocicat runs in a small server; say in the pull request why you need it and what it weighs.

## License

Your contribution is licensed as the [agreement](CLA.md) says, and Community stays available under the [AGPL-3.0](LICENSE).
