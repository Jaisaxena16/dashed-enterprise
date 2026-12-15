# Privacy

Dashed runs on your computer and collects nothing. There is no analytics, no usage reporting and no account, and it never talks to a server run by the Dashed project.

## Where your data is kept

Tasks, runs, uploads, schedules, project notes, settings and the activity log are all in one data folder:

- Windows: `%LOCALAPPDATA%\dashed-app`
- Mac: `~/Library/Application Support/dashed-app`
- Linux: `$XDG_DATA_HOME/dashed-app`, usually `~/.local/share/dashed-app`

To delete it, run `npm run uninstall -- --delete-data` and type `delete` when asked.

## What leaves your computer

Only what goes to services you set up yourself:

| Service | What is sent | When |
|---|---|---|
| Anthropic (Claude) | The prompts, files and tool results of each agent run | Every run, through your own Claude Code sign-in or API key, under your own agreement with Anthropic |
| Notion | Task reads and the changes you make | Only if you connect Notion |
| ntfy, Microsoft Teams, Slack or a webhook | A short alert. By default it names only the kind of event and the agent | Only if you turn alerts on and add a channel |
| MCP servers and plugins | Whatever each tool needs to do its job | Only the servers you have set up in Claude Code |
| GitHub and npm | Ordinary download requests | When you install, or run `npm run update` |

## The request desk

The request desk is off until you turn it on. Once it is on, anyone you give the link to can send you a request with their name and email. That makes you the one collecting their details, so the privacy law that applies to you applies here.

You can add your own notice under Settings, Requests, "Privacy notice", along with a link to your full privacy policy. The form shows both on its first screen and again just before someone sends. It also always tells people that AI agents read their request.

## Questions

Open an issue in the project's repository.
