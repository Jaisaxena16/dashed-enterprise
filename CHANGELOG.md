# Changelog

## 1.0.0 - 2026-12-11

The first release of Dashed for everyone.

### Agents and the floor

- A floor where each agent is a figure that shows what it is doing, with a board of every run.
- Built-in agents, custom agents you write yourself, and agents imported from your own Claude Code.
- Keep-working sessions that carry on toward a goal, rest when it is done, and park themselves at a usage limit.
- Several sessions per agent at once, with limits you set.
- Chains, a Chief of Staff that proposes and dispatches work, and automatic skill and MCP server routing for each run.
- Change agents that work in a private git worktree and show one difference to apply or discard.
- A **Needs you** inbox for every approval, question and finished piece of work.

### Tasks

- Tasks live in Dashed on your own computer, with a full editor, lists and file attachments.
- Notion is optional. Connect a token and a data source to read and write tasks there, and nothing is requested from Notion otherwise.

### Requests

- A request form that runs on your own install, on a separate port, with a link that has a secret part made on your computer.
- A private status page for each request, with a fixed timeline and notes you write.
- Rate limits, allowed email domains and your own areas and form title.

### Your own Claude Code

- Dashed uses your Claude Code sign-in or your API key, never its own.
- A Connection card shows the version, the sign-in, how it is billed and what loaded.
- Project settings and MCP servers load only for folders you trusted in Claude Code.
- A safety stop when Claude Code is about to use an API key while Billing is set to your Claude plan.
- A session hook that shows your terminal sessions in Dashed.

### Windows, Mac and Linux

- One code path for all three, with every difference in `server/platform.ts` and documented in `docs/PLATFORMS.md`.
- Data folders in the usual place for each system, an optional `env` file for secrets on Mac and Linux, and orderly shutdown on all three.
- An `npm run setup`, `start`, `stop`, `status` and `uninstall` command line that makes shortcuts and start-at-sign-in items for each system.
- A first-run welcome that shows what Dashed found and asks for your work folders.
- Continuous testing on Windows, Mac and Linux.

### Security

- The app listens on 127.0.0.1 only, with a launch link, a cookie and a request header check.
- One tool policy for every agent action, with denials for credentials, force pushes and publishing, and a question to you before anything is sent, posted or shared through your connected tools.
- See `SECURITY.md` for the threat model.
