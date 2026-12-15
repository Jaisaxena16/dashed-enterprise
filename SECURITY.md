# Security

## Reporting a problem

Report security issues privately to the maintainers. Please do not open a public issue for a security problem, and do not post a launch link, token or request link in any report.

Include what you did, what you expected, what happened and the version (from `package.json`). Dashed runs on your own computer, so most reports are about what an agent, a request or another program on your network could do.

## What Dashed is

Dashed is a local app. It runs on your computer, uses your own Claude Code sign-in or API key, and has no server of its own, no account system and no outside service that holds your data.

## Threat model

### The main app

- It listens on **127.0.0.1 only**. Nothing outside your computer can connect to it.
- You open it with a **private launch link**. The link sets a **cookie**, and every request that changes something must also pass a same-origin check and carry the `x-dashed` header. A web page open in another tab cannot use your session.
- Another browser on this computer signs in through **Add a device**: the new browser shows a six-digit code and you approve it in Dashed. Too many wrong codes pause approvals. **Sign out every other device** replaces the keys.
- `npm stop` talks to the running copy with its own random stop token.

### The request desk

- The request form is the **only part of Dashed meant to be reached by people you do not know**, and only if you turn it on. It is a separate small server with no cookies, no session and no route into the app.
- By default it listens on this computer only. **People on my network** opens it to other devices, which is plain HTTP; put it behind HTTPS before sharing it outside a network you trust.
- The link has a 128-bit secret. Wrong paths and wrong secrets answer 404 with an empty body. Each status page has its own 128-bit token, stored as a hash.
- Everything shown is escaped, the pages send a strict Content Security Policy, and what a person types reaches agents only as marked untrusted text. Agent text can never reach the status page timeline.
- Bodies, headers, connections and the number of submissions are capped, and a hidden field and a minimum fill time quietly turn bots away.

What it does not protect against: anyone who has your request link can send you a request, and anyone who has a status link can read that status page. Treat both like a shared address and make a new request link if one leaks. See [docs/REQUESTS.md](docs/REQUESTS.md).

### Agents

- One **tool policy** checks every tool call an agent makes, in two places. Hard denials always win: credential files and folders (`.ssh`, `.aws`, `.claude.json` and similar), `.env` files, Claude Code's own settings, the `.git`, `.github` and `.vscode` folders, force pushes, publishing packages, dangerous commands and Dashed's own ports.
- Web tools never reach this computer or the local network. A browser tool (such as Playwright) may open local pages, such as a dev server, but never Dashed's own ports. A page you run on your own computer can still link or redirect the agent's browser elsewhere, so only open pages you trust.
- Tools that change data **ask you first** in the **Needs you** inbox. Built-in tools Dashed does not know are denied. An MCP tool Dashed cannot place as a read asks you.
- **Agents ask you before they send, post or share anything through your connected tools.** Tools whose names plainly send, post, publish, delete, execute, trigger, merge, push or pay are refused, whichever MCP server provides them. On a mail, chat, messaging, calendar or support desk server, anything that could still reach other people (a draft, a comment, an added message, a share or an invite) asks you every time, and "Allow for this run" is never offered for it.
- **No web without permission.** An agent without web access cannot open a public web page, not even through a browser tool: its browser may open pages on this computer only. A run started from a request, a tracker task, a chain step or a proposal uses only the MCP servers set on its agent, never "Use all my MCP servers", so text from other people cannot reach a server you did not give that agent.
- Change agents work in a **private git worktree** and you see one difference before anything is kept. Dashed never pushes.
- Your own hooks do not run inside agent runs, and a folder's project settings load only if you trusted that folder in Claude Code.
- Anything that looks like a secret is removed from the environment an agent sees.

### Secrets and files

- Secrets come only from **environment variables**, or on Mac and Linux from the `env` file in the data folder, which Dashed ignores unless only you can read it. They are never written into the project or logged.
- The data folder is readable by you alone (mode 700 on Mac and Linux). The session token, hook token, stop token, request link and issued-link list are written at **mode 0600**.
- The launch link and tokens are never printed by the command line tools.
- Backups **do** include `alerts.json`, which holds your Teams, Slack and webhook addresses (a webhook address is a secret: anyone with it can post to your channel). This is deliberate, so a restore brings your channels back. Keep backups as private as the data folder, and rotate a webhook if a backup leaves your control. An ntfy token is never stored: only the name of its environment variable is, and that name must start with NTFY_. Alerts are sent only to https addresses and to plain-http addresses on your own network. Addresses on this computer (unless DASHED_ALERTS_LOOPBACK=1), 0.0.0.0 and the link-local and cloud metadata ranges are refused at save and again at send time, with every address a name resolves to checked. The message is sent to the very addresses that were checked (the connection is pinned to them), so a name that changes its answer between the check and the send cannot lead Dashed to a refused address; the certificate is still checked against the typed name.

## Out of scope

- Anyone who already has full access to your computer or your user account. They can read your data folder and your Claude Code sign-in.
- A launch link, token or request link that you shared or posted yourself.
- Plain HTTP on a network you chose to open the request form to, without a proxy.
- The behaviour of Claude Code, Claude models, Notion or other tools Dashed connects to, apart from how Dashed calls them.
- Amazon Bedrock, Google Vertex or a custom base URL set in your own Claude Code settings. Dashed cannot see that a run is billed there.
- Denial of service from a person you trusted with your computer.
- Reports that need the policy or listeners changed so that they are open on purpose.
