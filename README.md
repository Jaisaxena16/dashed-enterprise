# Dashed

Powered by Claude.

Dashed is a local command centre for your AI agents. It runs on your own computer and shows every agent at work as a figure on a floor.
You give your agents tasks, and Dashed asks you before anything important happens.

Dashed connects to your own Claude Code. It uses your sign-in or your API key and keeps your files and settings on your computer. Agents ask you before they send, post or share anything through your connected tools.

## What you need

- A computer running Windows, Mac or Linux.
- Node 24 or newer, from [nodejs.org](https://nodejs.org). The current LTS version is a good choice.
- Claude Code, installed and signed in. Install it with `npm install -g @anthropic-ai/claude-code`, then run `claude` once in a terminal and sign in.
- Git, if you want agents to make changes in a private copy of a project and show you the difference before anything is kept.

## Install

Open a terminal and run these three commands. They download Dashed, move into its folder and set it up.

```
git clone https://github.com/vsmaai/dashed-enterprise.git
cd dashed-enterprise
npm run setup
```

While the repository is private, you need an invitation to it before `git clone` works. Ask the maintainers for one.

`npm run setup` checks your computer, installs what Dashed needs, builds the interface and asks a few questions. It offers a desktop shortcut and a start-at-sign-in item, asks which folders your agents may work in, and then starts Dashed, so you do not need to run anything else the first time. Add `-- --yes` to take every default.

Later, `npm start` starts Dashed in the background and opens it in your browser, and `npm run status` tells you whether it is running.

The first time Dashed opens, a short welcome shows what it found in your Claude Code and asks for your work folders. You can change everything later in Settings.

## Everyday use

- `npm start` starts Dashed and opens it. If it is already running, it just opens it again.
- `npm stop` stops Dashed and any agent runs it started.
- `npm run status` says whether Dashed is running, and shows its version, port, data folder, how long it has been running and its process number. If the data folder cannot be written to, it says so.
- `node scripts/dashed.mjs --version` prints the installed version.
- `npm run update` brings Dashed up to date. It stops if you have changes of your own in the folder. Otherwise it pulls the newest version, installs what it needs, rebuilds, and starts Dashed again if it was running.
- Open Dashed from the desktop shortcut if you chose one. It starts Dashed when needed and opens it with your private launch link.
- Give a task to an agent by dropping the task on the agent's figure, or write a request in the command bar. The agent works in your allowed folders and asks you in **Needs you** before anything that changes something.

Dashed listens on port 4650. Set `DASHED_PORT` to use another one. A copy on another port keeps its own data.

## Backups, restore and the activity log

Dashed keeps a copy of your data in a second file for every store, and if a file is damaged it moves the damaged file aside (it is renamed with `.corrupt-` and the time), restores the last good copy and shows a notice in the app. You can dismiss the notice. If Dashed cannot save a change, it says so plainly and undoes the change instead of pretending it worked.

- **Back up now** in Settings makes a backup straight away. Dashed also makes one by itself each day, when the last one is more than 24 hours old, and keeps the newest 10 in the `backups` folder inside the data folder.
- `npm run backup` makes a backup from the command line. Add `-- --out <folder>` to put it somewhere else, such as an external drive. A backup is a timestamped folder with a `manifest.json` that lists every file and its checksum. Sign-in keys, process and port files, the launch link and logs are left out on purpose.
- `npm run restore -- <folder>` puts a backup back. It checks every checksum first, refuses to run while Dashed is running, moves your current data to a `before-restore` folder next to it, and then copies the backup in. Nothing is deleted. Your activity log and your list of backups stay with the live data, so what happened since the backup is not lost, and the restore itself is added to the log. A backup keeps one copy of each upload that has not changed, so ten daily backups do not mean ten copies of your files.
- **Activity log** in Settings shows what happened: runs started and finished, approvals, task, agent and settings changes, request form link changes, requests received, backups and recoveries. You can filter it by kind and download it as a spreadsheet file or as JSON lines. The list shows the newest 100 lines, and the download holds every line. The log is kept as one file per month in the `audit` folder, is only ever added to and is never pruned. It never records passwords, keys or tokens.
- `http://127.0.0.1:4650/api/health` also reports the version, how long Dashed has been up, and whether the data folder is writable.

## Tasks

Tasks live in Dashed, on your computer. You can add, edit, group and hand out tasks with no other account.

When an agent finishes a task you started, the answer comes back to the task as a Result: a short summary, the files it wrote and when it finished. The task moves to a status you have called review (a "Waiting" status with the word review in its name), or stays where it is and says "Ready for review". Open the task to Accept it, which moves it to your first finished status, or Send back with a note, which carries on the same agent session with your note. A failed run shows its error with Try again, and a run you started from the command bar has Save as task in its drawer.

## Project memory

Tasks, then Projects, holds notes your agents read before they start: goals, decisions, people, do and don't, and things learned. A project covers some task categories and work folders; every run for one of them gets its notes, up to 8,000 characters. Each page keeps its last 20 versions, with Restore.

Agents can suggest a line to remember, but nothing is saved until you choose Keep, Edit or Discard in Needs you. Notes live as Markdown files in the data folder (`projects/`) and are part of every backup. Dashed never writes into your work folders, and Claude Code still reads CLAUDE.md there.

## Schedules

Agents, then Schedules, lists the work that starts by itself: the Morning briefing and any schedule you add. Each one has a name, an agent, the words it is given, the days and the time, and an optional spend limit. Nothing runs while Autopilot is off, nothing starts the moment you switch a schedule on, and a time missed while Dashed was closed catches up only if it is under six hours old. Home shows the next few under Coming up.

Notion is optional. If you set `NOTION_TOKEN` and choose a data source in Settings, Dashed reads your tasks from Notion and writes the changes you make back. Without it, nothing is ever requested from Notion.

## Alerts when you are away

Settings, then Alerts, sends a short message to your phone or a team chat when something needs you. It is off until you switch it on.

- Channels: ntfy (a free phone app and service, or your own server), Microsoft Teams, Slack, or any webhook that takes JSON. Add as many as you like. Each has a Send a test alert button, and a failed send shows under the channel with the time and the reason.
- Events, each with its own switch: something needs you, a result is ready for review, a run failed, work was held by a limit, and the weekly report.
- Privacy: by default a message says only the kind of thing and which agent. Include details is a separate switch, and even then the line is cleaned of keys and personal details and cut to 200 characters. Links and mentions are removed, and Slack and Teams markup is escaped. A line is added only for work you started yourself: nothing that came from a request, a tracker task or another outside source, and no file contents, is ever sent.
- ntfy: Dashed makes a long random topic for you. Anyone who knows a topic can read it, so keep it private. A private server's access token is read from an environment variable whose name you type here; the name must start with NTFY_ (for example NTFY_TOKEN), so a key for another service can never be sent to it. The token itself is never stored.
- Where alerts may go: any https address, and plain http only to an address on your own network (10.x, 172.16 to 172.31, 192.168.x, fc00::/7), such as your own ntfy server. An address on this computer (127.x, ::1, localhost) is refused unless DASHED_ALERTS_LOOPBACK=1 is set, and 0.0.0.0 and the link-local and cloud metadata addresses (169.254.x, fe80::/10) always are. A name is looked up when the alert is sent and every address it leads to is checked.
- Webhook addresses are kept in the data folder, never logged and shown only masked.
- A link back to Dashed is added only when a reachable address is set: the Requests Public address, or Address for alerts.
- Quiet hours hold alerts and send one summary when they end. Always send failures lets a failed run go at once.

## Limits and the weekly report

Settings, then Limits, sets how much the agents may spend. Amounts are the API-equivalent estimate Dashed shows on every run, in US dollars. They are not a bill.

- An overall daily and monthly limit, a daily limit for one agent (in the agent editor), and a plan guard that pauses new runs when your Claude plan is above a share (90 percent by default) of its 5-hour or weekly limit.
- Quiet hours stop Dashed starting work on its own during the hours you choose.
- Work you start yourself asks first when it would go over a limit: "This goes over your daily limit of $25. Start anyway?" A Start anyway is written to the activity log.
- Work Dashed starts on its own (schedules, autopilot, chains, the request desk) is held, not dropped. Needs you shows "Held: the daily limit of $25 is reached. Start anyway or wait until tomorrow." Held work starts by itself when the day, the month or quiet hours roll over, or when you raise the limit, one run at a time, each reserving its own cap against what is left of the allowance, so ten runs waiting for midnight never share more than one allowance. With less than a cent left, a run is held rather than run uncapped. Start anyway covers that one run (and is audited): it is still capped at the agent budget, or a smaller schedule budget, and the runs that follow it are checked again. A held run survives a restart, and "Keep waiting" leaves it held and still starting by itself.
- What was spent is kept in its own daily ledger (`spend-ledger.json`), not read from the list of runs, so the monthly limit stays right on a busy month. Cost counts on the day it was spent.
- Limits save on their own with Save limits; the rest of Settings saves with Save settings.
- Home shows today and this month against the limits under Spending.
- The weekly report is made every Monday at 8:00 (you can change the day and time), or when you choose Make the report now. It covers agent hours, tokens, estimated cost, runs by agent, tasks moved to done in Dashed, results accepted and sent back, approvals given and held runs. Open it from Home or the command bar, download it as Markdown, and Dashed keeps 52 weeks. Reports made on request are kept apart (the newest 5, one per day), so they never push weekly ones out. When the weekly report event is on in Alerts, the numbers are sent too.

## Requests

Requests let other people ask you for something without having Dashed. The request form is off until you turn it on, in the welcome or in Settings under Requests. Once it is on, Dashed gives you a link with a secret part that was made on your computer. Anyone you share it with fills in a short form and gets a reference and a private status page.

- The form runs on your own install, on its own port (4651 by default). There is no shared server and no account.
- The status page shows only the reference, the title, a plain status and a timeline. It never shows email addresses, agent names or anything an agent wrote.
- The Service Desk agent reads each request, picks an agent and starts work where it is safe. Anything that could change something waits for you.
- The form is reachable from this computer only unless you choose **People on my network** in Settings.

See [docs/REQUESTS.md](docs/REQUESTS.md) for the settings, what the person sees and how to put the form behind your own domain.

## How Dashed uses your Claude Code

Dashed agents run on the Claude Code you already have. Dashed does not ship its own model access and has no account system.

- **Your sign-in or your key.** By default agents use your Claude plan sign-in. In Settings you can choose API key instead, and runs are then billed to your Anthropic API account.
- **Runs use your plan's limits or your key's billing.** Every agent run counts against your Claude plan limits, or is charged to your API key. Dashed does not add a cost of its own, but it does not hide yours either. Many agents working at once use a lot of either one. Settings lets you limit how many run at the same time and how much one agent may spend.
- **Your settings load by trust.** Your user settings, skills and MCP servers always load. A project's own settings and servers load only for a folder you have already trusted in Claude Code.
- **A safety stop for billing.** If Claude Code is about to use an API key while Billing is set to your Claude plan, Dashed stops the run and says so.

Details are in [docs/CLAUDE-CODE.md](docs/CLAUDE-CODE.md).

## The security model

- **Everything stays on your computer.** The main app listens on 127.0.0.1 only. It opens with a private launch link, then a cookie, and every change needs the same-origin check and an `x-dashed` header.
- **The request form is the only thing other people can reach**, and only if you turn it on. It is a separate, small server with its own limits, and it has no way into the app. It is open to your network only if you choose **People on my network**.
- **Agents are fenced in.** One policy checks every tool call. It refuses credential files, Claude Code's own settings, `.env` files, force pushes, publishing packages and tools that plainly send, post or pay. Tools that change data ask you first. Agents ask you before they send, post or share anything through your connected tools, and each of those asks is for that one action only.
- **No web without permission.** An agent without web access cannot open a public web page, not even through a browser tool. Its browser can only open pages on this computer, never Dashed itself. Work started from a request or a tracker task uses only the MCP servers set on its agent.
- **Secrets stay out of files in the project.** They come from environment variables, the per-system `env` file or your system's secret store. Token files are readable by you alone.

The full threat model is in [SECURITY.md](SECURITY.md).

## Mac, Windows and Linux notes

Dashed runs the same on all three. The data folder, the `env` file for secrets, how runs are stopped, and the items that differ are in [docs/PLATFORMS.md](docs/PLATFORMS.md).

## Uninstall

```
npm run uninstall
```

This removes the desktop shortcut, the start-at-sign-in item and the session hook. Your Claude Code `settings.json` is backed up first. Add `-- --delete-data` to also delete Dashed's data folder. You must type `delete` to confirm.

## Troubleshooting

- **"Dashed needs Node 24.0 or newer."** Install the current LTS from nodejs.org, open a new terminal and run `npm run setup` again.
- **"Claude Code is not installed, or it is not on your PATH."** Run `npm install -g @anthropic-ai/claude-code`, then open a new terminal and run `npm run setup` again.
- **"Claude Code is not signed in."** Open a terminal, run `claude` and sign in. Then press Refresh on the Connection card in Settings, or run `npm run setup` again.
- **"Dashed did not answer within 30 seconds."** Open the log it names (`logs/server.log` in Dashed's data folder). Another program may be using port 4650. Set `DASHED_PORT` to a free port, or stop that program.
- **"Dashed stopped this run because Claude Code was about to use an API key."** An `ANTHROPIC_API_KEY`, an `apiKeyHelper` or a saved key is set while Billing is on your Claude plan. Remove the key, or set Billing to API key in Settings.
- **"This folder is not trusted in Claude Code."** The folder's own settings, `CLAUDE.md` and MCP servers did not load. Open the folder in Claude Code once and accept the trust prompt.

Two more that come up: if Dashed is running but the launch link could not be read, run `npm stop` and then `npm start`; and if a build stops part way, run `npm run build` to see why.

## Use it responsibly

Dashed starts agents that can read and change your files, run commands and spend from your Claude plan or API account. Read what they produce before you rely on it. Keep approvals on for anything that sends, publishes or deletes. Your Claude account is still covered by Anthropic's terms, and you are the one bound by them.

Nothing Dashed or its agents write is legal, financial or other professional advice.

Dashed is not made by Anthropic.

## Privacy

Dashed collects nothing. Your data stays on your computer and only goes to services you set up. The details are in [PRIVACY.md](PRIVACY.md).

## Licence

Apache License 2.0. See [LICENSE](LICENSE). Copyright 2026 The Dashed authors.

The fonts and the 3D figure come from others and keep their own licences. They are listed in [docs/THIRD-PARTY.md](docs/THIRD-PARTY.md).
