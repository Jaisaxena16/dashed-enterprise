# How Dashed uses your own Claude Code

Dashed agents run on the Claude Code you already have on this computer. They use your sign-in, so nothing extra is billed to you unless you choose it.

## What an agent run loads

- Your user settings, always: your skills, plugins you have enabled, and your own MCP servers.
- Your project and local settings (`CLAUDE.md`, project skills, permission rules, project `.mcp.json`), **only for a folder you have trusted in Claude Code**. See the trust rule below.
- Your own MCP servers (user, project and plugin), when **Use all my MCP servers** is on. This is the default. Every server loads into every run, which uses more of the model's context. Turn it off and agents use only the servers Dashed picks for each task.
- Your claude.ai connectors, when **claude.ai connectors** is on. This is the default.

## The trust rule

Dashed reads your own Claude Code trust answer for the folder a run starts on (`hasTrustDialogAccepted` in `~/.claude.json`, or in `$CLAUDE_CONFIG_DIR/.claude.json` when that variable is set; your Claude folder moves with it), using the same rules as Claude Code 2.1.325. Agents are still not allowed to read that file; only Dashed does.

- Inside a git repository, Dashed checks the folder and each parent up to the repository root, and stops there. Trust recorded on a folder above the repository root does not count.
- Outside any repository, it checks the folder and each parent up to the top of the drive. The nearest entry with trust accepted decides.
- Trust on your home folder is session-only in Claude Code, so an entry for the home folder never makes a folder trusted, whether it is the home folder itself or anything under it.

- **Trusted folder:** user, project and local settings load. With Use all my MCP servers on, every `.mcp.json` server (in the working folder and above it) that you have not approved in Claude Code is switched off by name, and servers you disabled stay off. Approvals are read from the `~/.claude.json` entry and from `enabledMcpjsonServers`, `disabledMcpjsonServers` and `enableAllProjectMcpServers` in your user `settings.json` and in the project `.claude/settings.json` and `settings.local.json` (read from the folder the run started on as well as the working folder, because a private worktree has no untracked `settings.local.json`). Approvals add up, and a disable always wins.
- **A `.mcp.json` that cannot be read** (a syntax error, a permissions problem; a byte order mark is accepted) is treated as untrusted: only your user settings load, and the run shows "Dashed could not read <file>, so this folder's project settings and MCP servers were not loaded."
- **Folder not trusted:** only your user settings load, and the run shows a note: "This folder is not trusted in Claude Code, so its project settings, CLAUDE.md and MCP servers were not loaded. Open it in Claude Code once and accept the trust prompt to use them."

This exists because, in a live check against Claude Code 2.1.325, project settings load with no trust prompt when Claude Code runs this way:

- `scripts/live-probes/project-api-key-helper.mjs`: a project `apiKeyHelper` runs its command at start.
- `scripts/live-probes/project-mcp-autostart.mjs`: a project `.mcp.json` server starts at init. The settings `enableAllProjectMcpServers: false` and `enabledMcpjsonServers: []` do not stop it; `disabledMcpjsonServers` does. With user settings only, it never loads.

Both checks stop at the first message from Claude Code, so they send nothing to a model and cost nothing.

## What stays under Dashed's control

- **Your own hooks do not run inside Dashed agents.** Dashed turns all hooks off for agent runs, so a hook you wrote for the terminal never fires there.
- Dashed's own safety hook sees every tool call, MCP tools included. In a live check (`scripts/live-probes/ask-vs-project-allow.mjs`), a project permission rule that allows a tool, together with a project default mode of `bypassPermissions`, did not turn a Dashed "ask" into an allow: the call still waited for you.
- Runs always start in the standard permission mode, whatever a settings file asks for.
- For MCP tools the same verb rules apply to every server, picked or not: tools that send, post, publish, delete, execute, trigger, merge, push or pay are refused, and tools that change data ask you first.

## Sign-in and billing

- The `CLAUDE_CONFIG_DIR` and `CLAUDE_CODE_OAUTH_TOKEN` variables are passed to Claude Code so it finds your own configuration and sign-in. They are never passed to git, to test commands or to any other process Dashed starts.
- **Billing** is "Claude plan" by default. If Claude Code is about to use any API key instead (from `ANTHROPIC_API_KEY`, an `apiKeyHelper` or a saved key), Dashed stops the run and tells you.
- Choose "API key" and runs are billed to your Anthropic API account, not your Claude plan. Dashed then passes the `ANTHROPIC_API_KEY` from your environment to Claude Code only.
- Amazon Bedrock, Google Vertex and a custom `ANTHROPIC_BASE_URL` set in your own settings are not detected. Claude Code reports them as no API key, so Dashed cannot tell that a run is billed elsewhere.
- Every other variable that looks like a secret is removed from what agents see.

## The Connection card

The top of Settings shows what Dashed found: the Claude Code version, whether you are signed in, how the sign-in is billed, and how many skills, MCP servers and plugins are available. It asks Claude Code for this without sending any message, so nothing is spent. The answer is kept for a minute, and Refresh asks again. If you are not signed in, open a terminal, run `claude`, and sign in, then press Refresh.

The card also installs and removes the session hook. Dashed saves a backup of your Claude Code `settings.json` before it changes it.
