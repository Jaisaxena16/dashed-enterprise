<div align="center">

<img src="web/public/favicon.svg" width="104" height="104" alt="Dashed logo">

# Dashed

**Your skills and plugins, organised as agents.**

A local command centre for the Claude Code you already have. Give each agent the skills and MCP servers<br>for its job, chain agents together, and watch them all work in one room.

[![CI](https://github.com/Jaisaxena16/dashed-enterprise/actions/workflows/ci.yml/badge.svg)](https://github.com/Jaisaxena16/dashed-enterprise/actions/workflows/ci.yml)
[![Licence: Apache 2.0](https://img.shields.io/badge/licence-Apache_2.0-0D0C0A)](LICENSE)
[![Node 24+](https://img.shields.io/badge/node-24%2B-0D0C0A)](https://nodejs.org)
![Windows, macOS, Linux](https://img.shields.io/badge/Windows_%C2%B7_macOS_%C2%B7_Linux-0D0C0A)
![Telemetry: none](https://img.shields.io/badge/telemetry-none-FD6029)

[**Watch the film**](https://cdn.jsdelivr.net/gh/Jaisaxena16/dashed-enterprise@main/docs/media/dashed-launch-film.mp4) &nbsp;·&nbsp; [Quick start](#quick-start) &nbsp;·&nbsp; [Ways to set it up](#ways-to-set-it-up) &nbsp;·&nbsp; [Security](#security) &nbsp;·&nbsp; [Guide](docs/GUIDE.md)

<a href="https://cdn.jsdelivr.net/gh/Jaisaxena16/dashed-enterprise@main/docs/media/dashed-launch-film.mp4"><img src="docs/media/dashed-preview.gif" width="100%" alt="Preview of the Dashed launch film: skills and plugins sort themselves under four agents, a new agent builds itself block by block and changes its look, the built-in team lines up, a task card is handed to an agent and comes back, and the end card reads Run Claude like a team."></a>

<sub>The full tour in a minute and a half, with sound. Click the preview to play it.</sub>

</div>

## Why Dashed

The more skills, plugins and MCP servers you add to Claude Code, the harder it is to remember which to use for what. Dashed organises them as agents. Each agent has a job and carries the tools for it, so you pick who does the work instead of which tools to load.

**Dashed is not a skill pack.** It installs no skills, plugins or MCP servers. It reads the ones already in your own Claude Code, on your own computer, and helps you put them to work.

| Without Dashed | With Dashed |
|---|---|
| You remember which skill fits the job | The agent carries its skills, and a Skill Router picks the rest for each task |
| Every MCP server you own is in play | A run gets only the servers its agent needs |
| You paste the same four prompts every day | You save them once as a chain, and each step hands its result to the next |
| Sessions are spread across terminal windows | Every agent is in one room, live |
| You find out afterwards | Anything that needs a decision waits in **Needs you** |

## Quick start

You need [Node 24 or newer](https://nodejs.org), [Git](https://git-scm.com), and Claude Code installed and signed in (`npm install -g @anthropic-ai/claude-code`, then run `claude` once).

```bash
git clone https://github.com/Jaisaxena16/dashed-enterprise.git
cd dashed-enterprise
npm run setup
```

`npm run setup` checks your computer, installs and builds Dashed, asks which folders your agents may work in, offers a desktop shortcut, and starts it. Add `-- --yes` to accept every default. After that, `npm start` opens it.

### Your first five minutes

1. Press <kbd>Ctrl</kbd>+<kbd>K</kbd> and type a request, for example `researcher: compare three open source licences`.
2. Watch the Researcher open its laptop. Click the figure to see each step and which skills were loaded.
3. If it needs permission, the request appears under **Needs you**. Allow it, deny it, or snooze it.
4. Read the result, then accept it or send it back with a note. The same session carries on.

## What you get

<table>
<tr>
<td width="50%" valign="top"><img src="docs/media/agents.webp" alt="An agent called Motion Director next to the skills and MCP servers drafted for it"><br><b>Agents that keep their tools</b><br>Describe a job in one sentence. Claude drafts the brief, skills, MCP servers, look and limits. You check it, change it and save it.</td>
<td width="50%" valign="top"><img src="docs/media/loaded.webp" alt="A run showing that 4 skills and 2 MCP servers were loaded out of 52 on the computer"><br><b>Only what the job needs</b><br>Each run shows exactly what was loaded, and a tick beside what the agent used.</td>
</tr>
<tr>
<td valign="top"><img src="docs/media/chain.webp" alt="Researcher, Builder, Reviewer and Tester passing work along a chain"><br><b>Chains</b><br>Turn a run of prompts into steps. Agents can work one after another or alongside each other, and each step receives the last result.</td>
<td valign="top"><img src="docs/media/needs-you.webp" alt="The Needs you panel with a decision waiting"><br><b>Decisions wait for you</b><br>Approvals, questions and results to review sit in one list, oldest first.</td>
</tr>
</table>

Also included:

- **Schedules and Autopilot.** Start work on chosen days and times, with a spending limit for each schedule.
- **Spending limits.** Daily, monthly and per agent, plus a guard that pauses new runs when your Claude plan is nearly used up.
- **Request form.** Let your team ask for things through a link. The Service Desk agent sorts them, and anything that would change something waits for you.
- **Alerts.** ntfy, Microsoft Teams, Slack or any webhook, with private wording by default.
- **Project memory.** Goals, decisions and rules your agents read before they start. Nothing is remembered until you keep it.
- **Private copies.** Agents that change code work in their own Git worktree and show you one diff to apply or discard.
- **Weekly report, daily backups and an activity log**, all on your own computer.

The [guide](docs/GUIDE.md) covers each of these in full.

<img src="docs/media/home.webp" alt="The Dashed home screen: agent time, tokens, plan usage, fifteen agents at work and the Needs you panel" width="100%">
<div align="center"><sub>The home screen. Pictures and film use sample data.</sub></div>

## Ways to set it up

**Create an agent**

| How | Where |
|---|---|
| Describe it in a sentence | **Agents**, then **New agent**, and let Claude draft it |
| Fill it in yourself | The same editor: identity, look, brief, behaviour, skills, MCP servers, limits |
| Bring your own | Import the agents you already have in Claude Code |
| Start with the built-in team | Thirteen agents are ready after setup |

**Choose how it gets its skills**

| Mode | What happens |
|---|---|
| Automatic | Its own core skills always load. The Skill Router adds a few that fit the task |
| All skills | Everything installed in your Claude Code is available |
| Only these | Exactly the skills you ticked, nothing else |

**Start work**

| How | Good for |
|---|---|
| Command bar (<kbd>Ctrl</kbd>+<kbd>K</kbd>) | A quick request to one agent |
| Drop a task on a figure | Work that already has a task |
| A chain | Anything you do in the same order each time |
| A schedule | Morning briefings, nightly checks, weekly tidy-ups |
| The request form | Work that other people ask you for |

### The built-in team

| Agent | What it does |
|---|---|
| Chief of Staff | Keeps your tasks honest: where each stands and what is next |
| Researcher | Researches on the web and reports with sources |
| Builder | Handles anything the others do not cover. Every shell command asks first |
| Fixer | Finds the root cause and makes the smallest safe fix |
| Reviewer | Reviews changes for bugs, security holes and needless complexity |
| Tester | Tests like a customer and adds the missing tests |
| Designer | Designs and polishes interfaces, proven with screenshots |
| Auditor | Looks for leaked secrets, risky permissions and technical debt |
| Robustness | Finds missing error handling and silent failures |
| Governance | Checks work against privacy, advertising and your own rules |
| Approvals | Turns a waiting decision into a one-page pack |
| Marketer | Drafts content in your voice. Never publishes |
| Service Desk | Sorts requests from your team |

Two chains come ready to use: **Fix and check**, and **Research to decision**.

## How it works

```mermaid
flowchart LR
  you([You]) --> room[Dashed<br>127.0.0.1:4650]
  team([Your team]) -- optional form --> desk[Service Desk] --> room
  clock([Schedules]) --> room
  room --> router[Skill Router<br>picks skills for the task]
  router --> agent[Agent run<br>your own Claude Code]
  agent --> policy{Policy check<br>on every tool call}
  policy -- allowed --> work[Your folders and MCP servers]
  policy -- needs a yes --> needs[Needs you] --> you
  policy -- refused --> stop[Blocked]
  work --> result[Result to review] --> you
```

Dashed runs on the Claude Agent SDK and uses the Claude Code you already have, with your plan sign-in or your own API key. It has no account system and adds no cost of its own. Runs count against your Claude plan, or are billed to your key. See [how Dashed uses Claude Code](docs/CLAUDE-CODE.md).

The interface is React, Vite and three.js. The server is TypeScript on Node, and data is stored as plain files on your computer.

## Security

Agents can read files, change files and run commands, so the limits are part of the design:

- **Local only.** The app listens on 127.0.0.1, behind a private launch link.
- **Every tool call is checked.** Credential files, `.env` files, force pushes and publishing packages are refused. Tools that change data ask first.
- **Approvals are narrow.** Permission to send, post or share is for that one action only.
- **The request form is separate.** It has its own small server, is off until you turn it on, and has no way into the app.
- **Secrets stay out of project files.** They come from environment variables or your system's secret store.

Read the [threat model](SECURITY.md) before you give an agent wide access, and use that page to report a vulnerability. Dashed collects nothing: see [PRIVACY.md](PRIVACY.md).

## Commands

| Command | What it does |
|---|---|
| `npm start` | Start Dashed and open it |
| `npm stop` | Stop Dashed and the runs it started |
| `npm run status` | Show the version, port, data folder and uptime |
| `npm run update` | Pull the newest version, rebuild and restart |
| `npm run backup` | Back up now. Add `-- --out <folder>` for another place |
| `npm run restore -- <folder>` | Check a backup and put it back |
| `npm run uninstall` | Remove the shortcut, sign-in item and session hook. Your data stays unless you ask |

Set `DASHED_PORT` to use a port other than 4650. A copy on another port keeps its own data.

## Troubleshooting

<details>
<summary><b>Common messages and what to do</b></summary>

<br>

- **"Dashed needs Node 24.0 or newer."** Install the current LTS from nodejs.org, open a new terminal and run `npm run setup` again.
- **"Claude Code is not installed, or it is not on your PATH."** Run `npm install -g @anthropic-ai/claude-code`, then open a new terminal and run `npm run setup` again.
- **"Claude Code is not signed in."** Open a terminal, run `claude` and sign in. Then press Refresh on the Connection card in Settings, or run `npm run setup` again.
- **"Dashed did not answer within 30 seconds."** Open the log it names (`logs/server.log` in Dashed's data folder). Another program may be using port 4650. Set `DASHED_PORT` to a free port, or stop that program.
- **"Dashed stopped this run because Claude Code was about to use an API key."** An `ANTHROPIC_API_KEY`, an `apiKeyHelper` or a saved key is set while Billing is on your Claude plan. Remove the key, or set Billing to API key in Settings.
- **"This folder is not trusted in Claude Code."** The folder's own settings, `CLAUDE.md` and MCP servers did not load. Open the folder in Claude Code once and accept the trust prompt.

Two more that come up: if Dashed is running but the launch link could not be read, run `npm stop` and then `npm start`; and if a build stops part way, run `npm run build` to see why.

</details>

## Questions

<details>
<summary><b>Does Dashed come with skills or plugins?</b></summary>
<br>No. It uses the skills, plugins and MCP servers in your own Claude Code and shows them in one place, so you can give each agent the ones for its job. If you have only a few, the built-in agents still work.
</details>

<details>
<summary><b>Do I need an API key?</b></summary>
<br>No. Dashed uses your Claude Code sign-in by default. You can choose an API key in Settings.
</details>

<details>
<summary><b>Does it change my Claude Code setup?</b></summary>
<br>Your skills, plugins and MCP servers stay where they are, and Dashed reads them. Showing your own Claude Code sessions in Dashed adds a session hook, only if you connect it, and your settings file is backed up first.
</details>

<details>
<summary><b>Can I open Dashed from another device?</b></summary>
<br>Not directly. The app answers only on the computer it runs on. Alerts can reach your phone, and the request form can be opened to your network.
</details>

<details>
<summary><b>Is it finished?</b></summary>
<br>It is in daily use and still changing. Read the <a href="CHANGELOG.md">changelog</a> before you update.
</details>

## Documentation

| | |
|---|---|
| [Guide](docs/GUIDE.md) | Tasks, memory, schedules, alerts, limits, requests, backups |
| [Claude Code](docs/CLAUDE-CODE.md) | Sign-in, billing, settings and trust |
| [Sessions](docs/SESSIONS.md) | Long-running sessions and how they carry on |
| [Requests](docs/REQUESTS.md) | The request form and using your own domain |
| [Platforms](docs/PLATFORMS.md) | Windows, macOS and Linux differences |
| [Security](SECURITY.md) and [privacy](PRIVACY.md) | Threat model, and what stays on your computer |

## Contributing

Issues and pull requests are welcome. For anything large, open an issue first.

```bash
npm ci
npm run dev         # server and interface, reloading as you edit
npm run typecheck
npm test            # uses a fake runner, so it spends no tokens
npm run leak-check  # looks for secrets and personal details
```

CI runs on Windows, macOS and Linux.

## Use it responsibly

Dashed starts agents that can read and change your files, run commands and spend from your Claude plan or API account. Read what they produce before you rely on it. Keep approvals on for anything that sends, publishes or deletes. Your Claude account is still covered by Anthropic's terms, and you are the one bound by them.

Nothing Dashed or its agents write is legal, financial or other professional advice.

Dashed is not made by Anthropic.

## Licence

Apache License 2.0. See [LICENSE](LICENSE). Copyright 2026 The Dashed authors. The fonts and the 3D figure keep their own licences, listed in [docs/THIRD-PARTY.md](docs/THIRD-PARTY.md).
