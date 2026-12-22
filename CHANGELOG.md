# Changelog

## Unreleased

- Windows: the launch link opens in your browser instead of the Documents folder.
- Windows: making the Desktop shortcut no longer hangs under antivirus tools that stall encoded PowerShell. A helper that does stall now times out, and a shortcut that cannot be made is skipped.
- Windows: a data folder ending in a backslash and a work folder with a comma in its name now work. A work folder on a network drive is refused with a reason.
- The session hook finds a Dashed that runs on another port or data folder.
- `npm stop` and `npm run update` wait long enough for a slow shutdown before ending the process.
- Security: files a browser tool writes follow the same rules as any other write.
- Security: a search with several file patterns can no longer read a credential file without being refused or asking, and more key file types are never read.
- Security: allowing a command no longer also allows the same command with different capitals, such as `git branch -D` after `-d`.
- Security: a backup cannot plant a sign-in key by changing the capitals of its file name.
- Dashed is open source under the Apache License 2.0 (`LICENSE`, `NOTICE`). The fonts and the 3D figure keep their own licences, listed in `docs/THIRD-PARTY.md`.
- New `PRIVACY.md`. Dashed collects nothing; the file lists what stays on your computer and what goes to the services you set up.
- The request form now tells people that AI agents read their request. Under Settings, Requests you can add your own privacy notice and a link to your privacy policy. The form shows them on its first screen and again just before sending.
- The README has a short "Use it responsibly" section.
- The weekly report's cost covers exactly seven days. The Monday a report ends on is counted once, in the next report.
- A schedule held by a spending limit lets its Held item go when Autopilot is switched off and on again, instead of staying held and saving every minute.
- With no work days chosen, the morning briefing shows as off with its saved time, not a next run that never comes. Its edit form no longer shows an empty When row.
- An alert to a name that cannot be looked up is not sent on that try. It is never sent without the address check.
- The Tasks page's Need you count matches what Needs you lists.
- Autopilot and schedules leave a task whose result is waiting for your review, so the result is not replaced before you see it. Run now still runs.
- A status change made by the Chief of Staff's Apply is recorded in the activity log, and the weekly report counts tasks finished that way.
- Results are no longer lost when a run ends before its task is loaded, for example a Notion task after a restart. A Review item stays while Notion cannot be read, and goes when the task is finished another way.
- Send back always reaches the agent, clears the Review item and is recorded, even when the task's status cannot be saved. Try again on a failed follow-up carries on the earlier session with the same note. Save as task puts a ready result up for review.
- A data file that another program keeps locked at start is never replaced. Dashed waits a few seconds, then shows that data read-only until a restart and tells you. If that is the request list, the Service Desk keeps its waiting items until then.
- Recovery notices name every kind of data in plain words.
- A squeezed chip in the top bar shows its full words in its tooltip.
- Editing a Notion task's name, description, notes or outstanding work never writes the text Dashed shows over the original when Dashed shows it changed: with contact details hidden, shortened, or without its links, mentions or formatting. Dashed says so and asks you to edit that field in Notion. Other fields on the task still save.
- The same holds for assignees kept in a Notion text or multi-select column: when Dashed shows them with contact details hidden, a name shortened, more than 10 names cut, or without their links or formatting, Dashed will not write them back and asks you to change them in Notion. Other fields on the task still save.
- Adding a task with "start now" when its agent cannot start (paused, removed, or the folder is outside your project folders) says the task was added and why the agent did not start. Saving again no longer adds the task twice.
- A deleted task no longer comes back on the Tasks board from a late update. If you restore it in Notion, it shows again on the next refresh.
- When a task change is refused, the card goes back only if nothing changed it since, so a later change that saved is kept.
- Two quick changes to the same task that are both refused leave the card on the last saved value, whichever refusal arrives first.
- Setting a task's progress to 1% on a Notion number column with no format no longer reads back as 100%.
- A Notion task trashed while one of your changes to it was on its way stays off the board.
- A Notion source with more than 5000 rows says so in the Notion panel in Settings, instead of silently showing only the first 5000.
- A message you send to a session parked before Claude Code started no longer replaces your earlier message: both are sent, oldest first.
- A message you send to a session whose automatic next turn is held by a spending limit starts your turn at once. Only turns Dashed starts by itself are held.
- After a restart, a session you wrote to still treats your message as the latest words, so the jobs it hands over start as you asked instead of becoming proposals.
- A message you send while a session works is kept if its folder is removed from Settings before the next turn. It is sent with your next message.
- After Dashed restarts, no session carries on until every Claude Code process left over from before has been checked, so a session that resumes never runs next to its own old process.
- A "Claude Code session is waiting for you" item raised before a restart now goes away when you answer in that session, and the next wait in that session does not add a second item.
- When your message turns a session's held automatic turn into your own turn and every slot is busy, the session says it is waiting for a free slot, and its Held item in Needs you goes at once.
- If you send a message, press Pause before Claude Code starts that turn, and then send another message, both messages are now sent once, oldest first. Before, the first one was lost.
- Cancelling a chain in the first seconds of a step, while that step is still starting, now stops that step's agent too. Before, the chain read cancelled while the agent kept working.
- A finished chain still reads Done after a restart, however many other jobs have finished since. Before, an older chain could read "stopped: Step 1 did not finish". A paused chain also keeps the step before its next one, so that step is not held and still gets the result.
- Start on a Chief of Staff or Service Desk suggestion that cannot start (the agent was deleted or is paused, or there is no work folder) now keeps the suggestion in Needs you and says why. Before, it left Needs you, was recorded as allowed and nothing started. The activity log records it as "Start pressed, but nothing started" with the reason, and only a Start that worked counts as an approval.
- While a Start on a suggestion is still starting its run, a second Start or a Dismiss pressed on another screen is refused with "Dashed is already working on this item." Before, it was reported as done: a Dismiss was silently ignored and the run started anyway.
- The Skill Router drops its cached picks when the list of skills and MCP servers is rebuilt (at start and after the startup check of which skills load), so a run is not handed a skill or server that the new list no longer offers. A server that signs out while Dashed runs is still noticed only at the next restart.
- "Allow for this run" on an MCP tool that runs commands (a terminal or process tool) covers only that exact call. A different command asks you again. A command through such a tool gets the same checks as a shell command: the credential files and Dashed addresses a shell command is refused are refused there too, and a command those checks cannot read with confidence asks you every time.
- MCP tool arguments are checked for credential files under any argument name (source, destination and others) and at any depth, not only under path or url.
- A shell command cannot hide a credential file name in a bracket wildcard (`.en[v]`) or in split quotes (`.en""v`). A search whose file pattern is a bracket wildcard is checked the same way.
- A network tool given this computer and one of Dashed's ports as separate words (`nc 127.0.0.1 4650`, `Test-NetConnection localhost -Port 4650`) is refused, like the same address written as one word.
- In a shell command, a bracket inside quoted text (a regex such as `grep -E '[0-9]+'`, a jq path such as `.items[0]`) is no longer treated as a wildcard, so these commands ask as usual and can be allowed for the run. An unquoted bracket is checked for every name it can match.
- Backslash escapes and brace lists cannot hide a credential file name in a shell command (`cat .en\v`, `cat .{env,}`, `cat ~/.np\mrc`): they are refused like `cat .env`. A word Dashed cannot spell out with confidence (a sequence such as `{1..3}`) is high risk and never allowed for the run.
- Checking an MCP tool call takes bounded time, however many arguments it has. A call with more than 32 file paths, or too big to check in full, waits for you every time instead of being allowed for the run.
- MCP arguments: under an argument that names a file (path, file, target, name, from and similar), a credential file name is also caught when written relative, as a bare name (`credentials.json`), as the last word of a value with spaces, and in JSON written inside a string. Free text such as a search query or an issue title may mention `.env` without being refused; a full path to a credential file is refused under any argument when it is written with a drive letter (`C:\...`), from the root (`/home/me/project/.env`, as Mac and Linux write every path, or `/Users/me/project/.env` on Windows, with no drive letter), from the home folder (`~/`) or with a Git Bash drive (`/c/...`). Under free text a path from the root counts as a file only when its first folder exists on this computer, so a route such as `/api/v1/users` or a regular expression such as `\w+\.npmrc` is not one; a full path to a file outside the agent's folders waits for you, as a path with a drive letter already did.
- On Windows a path with no drive letter (`/Users/me/x`) is checked on the drive of the agent's working folder, where the agent's own tools read it, not on the drive Dashed started from. Before, with the two on different drives, such a path could be judged as a different file.
- MCP arguments: a mail folder (`/Inbox`) under a folder argument, or a value such as a sort order, is no longer read as a file outside the agent's folders when its first folder does not exist on this computer. Under a file argument (path, file, source and the rest) such a value is still a file and asks. Every path argument is first worked out from its text, with `.` and `..` collapsed, so `/zzz/../Users/...` gets the same checks as `/Users/...`.
- PowerShell: a command keeps its usual ask, with allow for this run and always allow, only when it is made of plain words, -Parameters and quoted text with no variable (other than `$env:` and `$HOME`), backtick or `$(...)`. Anything more is high risk and can never be allowed for the run or always allowed, whatever program it runs: brackets of any kind (`(...)`, `[...]`, `{...}`), a method or property on a string (`'.eXv'.Replace('X','n')`), the operators `+`, `-f`, `-join`, `-replace` and `-split`, the call operator `&`, splatting (`@args`), here-strings, or a statement that starts with a string. Such a command is refused outright when the built value is the path of a file command (Get-Content, Set-Content, Copy-Item and the rest, also with a module prefix such as `Microsoft.PowerShell.Management\Get-Content` or behind `&`), given by position or by a parameter such as -Path, -LiteralPath, -Destination or -NewName. A wildcard bracket class in such a path that can match a credential name is refused too. A search pattern, a filter or text to write (`-Pattern`, `-Filter`, `-Value`, `-Encoding`) is not a path, so `Select-String -Path src\*.ts -Pattern 'TODO\('` and `Write-Output "copy $name"` are not refused; they ask at high risk. PowerShell's own curly quotes, en and em dashes and Unicode spaces are read the way PowerShell reads them, so `Get-Content '.env'` written with curly quotes is refused like the plain form, and any other non-ASCII character that is not inside quotes makes the command high risk. A command with Unicode quotes, dashes or spaces, in Bash too, is checked both with every such look-alike made ASCII and as the shell itself reads it, and a deny from either counts. This also applies to a command that starts powershell or pwsh, and to MCP shell tools on Windows, where such a command is never allowed for the run. A plain written path such as `Get-Content notes.txt` asks as before and can be allowed for the run.
- A bare 8.3 short name in a shell command (`cat ENV~1`, `Get-Content NPMRC~1`) is worked out against the run folder, so the short name of a credential file there is refused like its full name. Every other word written with `~` and a digit, relative or full, is never allowed for the run, and is high risk in the Bash and PowerShell tools, whether or not it names a file now: a short name names whatever file has it in the folder it is read in, and a file named `npm rc` gets the short name `.npmrc` gets elsewhere. A variable such as `$env:TEMP` that expands to a short name is not affected. A git revision such as `HEAD~1` is not treated as a file name, except under `git diff --no-index`. This applies to Bash, PowerShell and MCP shell tools. Under an MCP argument that names a file (target, name, file and similar), a bare short name is worked out the same way.
- A change of folder (cd, chdir, pushd, popd, Set-Location, sl, Push-Location, Pop-Location, also behind `builtin` or `command`) to a folder outside the run folder, or with no folder, `-`, `~`, a stack position such as `+1`, another drive such as `HKLM:`, or a variable prefix such as `CDPATH=..`, is never allowed for the run, and is high risk in the Bash and PowerShell tools, because the shell keeps the new folder for later commands. popd and Pop-Location always count, since they go back to a folder Dashed cannot see. Moving inside the run folder asks as before.
- A command that reads the user's or the machine's stored environment variables, where keys and tokens are kept, is refused. That covers any command naming the user or machine registry (HKCU, HKLM, `Registry::HKEY_CURRENT_USER`, `Microsoft.Win32.Registry` and the like) together with Environment, such as `reg query HKCU\Environment` and `Get-ItemProperty HKCU:\Environment`; `Win32_Environment` and `wmic environment`; and `[Environment]::GetEnvironmentVariable(s)` with any scope argument, such as 'User' or 'Machine'. This applies to Bash, PowerShell, MCP shell tools and powershell started from Bash. Reading the process's own environment (`$env:PATH`, `Get-ChildItem Env:`, `[Environment]::GetEnvironmentVariable('PATH')`) asks as before.
- Any read of the user registry (HKCU and HKEY_USERS, where keys and tokens are kept) is refused. A `reg query`, `export`, `save`, `copy` or `compare` has to name a plain HKLM, HKCR or HKCC key written out in full, so `reg query HKCU /s /f NAME`, `reg export HKCU hive.reg`, `reg query HKU\...` and a key in a variable are refused, and a command that runs reg and mentions HKCU or HKU is refused. This holds for reg written as `reg.exe`, a full path, quoted, with cmd's `^`, or through Start-Process; written with a backslash as Bash reads it (`r\eg`), a command that names HKCU or HKU is refused. Any command naming the `HKCU:` or `HKU:` drive, `Registry::HKEY_CURRENT_USER` or `Registry::HKEY_USERS` (or those long names on their own), `[Microsoft.Win32.Registry]::CurrentUser` or `::Users`, `RegistryHive` CurrentUser or Users, or `OpenBaseKey` is refused too. This applies to Bash, PowerShell, MCP shell tools and powershell started from Bash. A command whose program name is built while it runs (for example `& $r query HKCU`) is not refused but asks every time at high risk and can never be allowed for the run. `reg query HKLM\Software\...` asks as before.
- Every spelling of `-EncodedCommand` that PowerShell accepts, and `-EncodedArguments`, is refused: any prefix such as `-e`, `-enc` or `-EncodedC`, the aliases `-ec` and `-ea`, in any case and with `-`, `--` or `/`, among the switches of powershell or pwsh, also inside a quoted Start-Process argument list. Switches are read up to `-Command`, `-File` or the first word that is not a switch or its value; after that comes the command PowerShell runs, where `-ea` is `-ErrorAction` and asks as before.
- A `?` wildcard that can match a credential file name (`cat .e?v`, `Get-Content .np?rc`) is refused, like a bracket wildcard. In Bash a quoted `?` (a regex such as `grep -E 'colou?r'`) is not refused. A `*` wildcard is still high risk and waits for you every time.
- Playwright: the upstream of browser_route is checked as a web address. An agent without web access may only use this computer, and an upstream off this computer waits for you every time. Every file argument (snapshot and storage-state file names, a route's bodyFile, dropped files) gets the credential checks, and dropping files on a page waits for you every time, like an upload.
- An MCP file search (such as desktop-commander start_search) that includes hidden files, aims its file pattern at credential names, or runs in a folder holding credential files waits for you every time, like Grep.
- An agent whose shell is off is refused MCP tools that run commands (desktop-commander start_process and interact_with_process, terminal tools), the same way an agent without web access is refused the web.
- A command nested in a shell tool's options (`{options:{command}}`), or given as a program and its arguments, gets the full command check.
- The first screen the app loads hides keys and contact details the same way the live updates do. Before, an agent's text could show them until the first update arrived.

## 1.2.0 - 2026-12-15

This release adds five things: schedules for work that repeats, results that come back to the task, alerts when you are away, spending limits with a weekly report, and project memory. It also makes the app faster, easier to use with a keyboard, and safer to leave running. Each is described below.

### Schedules

- Agents, then Schedules, adds work that starts by itself: pick an agent, the words it is given, the days and the time, and an optional spend limit. The Morning briefing is the first one. Run now starts one at once without changing its usual times.
- Nothing starts while Autopilot is off, switching a schedule on never starts it straight away, and a missed time catches up only when it is less than six hours old. A schedule can also create a task for each run.
- The morning briefing saves from the Schedules dialog (time and days only; it follows Autopilot) and Sunday survives a Settings save. Skipped runs are counted, clocks that were ahead are put right, the slot is saved before a run starts, and only one Dashed per data folder runs the schedules.
- Home shows the next three under Coming up, one line each, with See all for the rest.

### Results come back to the task

- When a run that belongs to a task finishes, the task keeps a Result: the agent's answer (with Show all for a long one), the files it wrote, the run and the time. The task card shows Result ready, or Sent back, or Run failed.
- The task moves to the status you have called review (a Waiting status with review in its name). If you have none it stays where it is and says Ready for review.
- Accept moves the task to your first finished status and shows the agent's session as finished instead of leaving it waiting. Send back needs a note and carries on the same agent session with it. Both are recorded in the activity log.
- Needs you gets a "Review: task" item for each result, and the Tasks page counts it under Need you. It goes if you delete the task or finish it another way.
- A chain reports once on its task, from its last step. Stopped and interrupted runs leave a failed result with Try again. Accept and Try again wait while an agent is still working. Result text shows Markdown.
- A run started from the command bar has Save as task in its drawer.

### Alerts when you are away

- Settings, then Alerts: ntfy, Teams, Slack and generic webhook channels, five switchable events, quiet hours with one summary at the end, retries with a 10 second limit, a test button for each channel and the last failure shown under it. Off by default.
- By default a message names only the kind of thing and the agent. Details are a separate switch, are cleaned of keys and personal details and cut to 200 characters. They never include error text from a run that started from a request, a chain, Autopilot or a drag, and never text from requests or the tracker. Links and mentions are removed, and Slack and Teams markup is escaped.
- Webhook addresses are stored in the data folder and shown masked. An ntfy token is read from an environment variable that must start with NTFY_ and is never stored.
- Addresses on this computer are refused over https as well as http, and 0.0.0.0, link-local and metadata addresses always. Every address a name resolves to is checked, and the message is sent to the address that was checked, with the certificate checked against the name you typed. Redirects are not followed. Addresses on your own network work over http or https, and a port on this computer needs DASHED_ALERTS_LOOPBACK=1.

### Spending limits and the weekly report

- Settings, then Limits: daily and monthly limits, a daily limit per agent, a plan guard (90 percent by default) and quiet hours. Every way a run can start is checked in one place, including Triage on a request. Your own starts ask "Start anyway?" and are audited. Dashed's own starts are held as a Needs you item and start by themselves when the limit allows.
- Raising or removing a limit lets held work go within seconds and says "Held work is starting".
- A run never gets more budget than the smallest of the agent budget, the schedule budget and what is left of the day and month. Held runs share the allowance one at a time, and an allowance that rounds to nothing at the cent holds the run instead of running it uncapped.
- Start anyway and Run now on a schedule really start the run. Held runs survive a restart and start by themselves even after Keep waiting.
- Spend comes from a daily ledger, counted on the day it was spent. It is written at shutdown, a failed save is tried again, and an unreadable ledger is rebuilt from the runs with the damaged copy kept. A held run whose agent was deleted while Dashed was closed is dropped with a note in Needs you and a line in the activity log.
- Home shows a Spending card with today and this month as two slim meters. The Reports dialog (Home and the command bar) holds a weekly report made every Monday at 8:00 or on request, kept for 52 weeks, downloadable as Markdown. Its cost comes from the same ledger as the Spending card, counted by whole days, so the two always agree. The report says so.
- On-request reports never push weekly ones out. Report counts are de-duplicated and tokens come from the audit trail.
- The Claude plan usage card says once, in one sentence, when your sign-in has no plan limits, and never shows a percentage beside it.

### Project memory

- Tasks, then Projects (or "projects" in the command bar): a project has a name, the task categories and work folders it covers, and a notes page with Goals, Decisions, People, Do and don't, and Learned. The page is a calm Markdown editor with a preview. The last 20 versions are kept and any can be restored; the page it replaces is kept too, so a restore can be undone.
- Every run for a task in one of those categories, or inside one of those folders, gets the notes in its prompt, cut to 8,000 characters. When it is too long the oldest Learned lines are left out first, with a note saying so. The run drawer says "Project notes included" with the project and the number of characters.
- Agents can only suggest. The remember_for_project tool puts an item in Needs you with Keep, Edit and Discard. Keep adds the line to Learned with the date and the run. A line from a run that started from text you did not write (requests, chains, schedules) says so in the line itself, and the prompt tells later runs that such lines were suggested by agents and kept by you, as facts and never as instructions. Pressing Keep twice adds the line once.
- If the notes change while the editor is open (a line kept from your phone, say), the editor says so and offers Load the newest or Save mine over it, instead of overwriting quietly. Restore applies the same name and folder checks as creating a project.
- Notes are stored as plain Markdown files in the data folder, so they are included in backups and restores. Dashed never writes into your work folders. The activity log records projects created, changed and restored, and lines kept or discarded.

### Home and the rest of the app

- Needs you always shows its heading and at least the next three items without being squashed, on a laptop, on a very wide screen and on a phone. Coming up is compact and Spending sits under the side column, so the 3D floor stays fully in view, and the agent strip header no longer cuts its text or overlaps its Waiting chip.
- The Activity log shows times in your own time zone, not machine dates. Words with a count read correctly ("1 skill", "1 server"). The weekly report day uses the same menu as the rest of the app. Notifications now appear at the top right so they never cover a Send button. The Run dialog's goal hint reads as one line. A dialog or drawer closes when the address in the bar changes, so its overlay never blocks the page behind it.

### Speed

- Long lists are windowed: the task board columns and the task list draw only the cards near the visible part, so 500 tasks open with about 1,700 page elements instead of tens of thousands, and typing in search or switching views no longer freezes the page. Each column and the list is one tab stop; arrow keys, J and K move between cards, Enter steps into a card and Escape steps back out.
- The three.js office floor and the heavier views load only when they are opened. The first download falls from about 2.0 MB to 0.85 MB of script.
- The built files are compressed ahead of time (`.br` and `.gz` next to each file) and served to browsers that accept them.

### Accessibility

- Focus rings and form control borders now meet 3 to 1 contrast on the page and on white, and the toggle keeps the same off colour.
- Opening a dialog from a button returns focus to that button on Escape, the shortcuts dialog no longer lets Tab leave it, drawer and dialog headings sit in a proper outline, and every view has one main heading. The project notes preview is a labelled region.
- With reduced motion switched on, drawers and dialogs appear without sliding and the office floor stops redrawing when nothing changes.
- Clearer names for the agent table buttons, the usage meters and the activity list. Board cards report their place ("3 of 40") and the task list reports its row count.

### Fixes

- Each view has its own address (`#/home`, `#/tasks` and so on), so Back, Forward and a refresh keep you where you were.
- A page or dialog that fails to load shows a calm message with a Reload Dashed button, after one automatic reload that cannot loop. A missing built file answers 404 instead of the app shell, and a compressed copy older than its original is never served.
- Closing or deleting a request takes its waiting dispatch item out of Needs you. A chain run that has ended is no longer shown as running again by a late update.
- Turning Autopilot on never runs anything straight away. Settings shows when the next briefing is due and has a separate Run the briefing now button.
- Focus goes to the next card when the focused card is moved, deleted or filtered out. A card dropped in another column no longer stays pinned.
- The recovery notice is hidden until the welcome is finished, then shown. A folder on another computer gets its own message in the welcome. Column labels say "1 task".
- Uninstall with Delete my data now removes every file the server writes (alerts, held runs, the spending ledger, reports, results, project notes and the schedule lock). The lock is never included in a backup. A test fails if a new store is added without being listed.

## 1.1.0 - 2026-12-14

Safer data, a real audit trail and easier upkeep.

### Data safety

- A damaged data file is moved aside as `<name>.corrupt-<time>` instead of being overwritten, and Dashed restores the last good copy. The recovery is logged, recorded in the activity log and shown as a notice you can dismiss.
- The last good copy is only replaced from a file that read correctly.
- If a change cannot be saved, the change is undone and the answer is a plain sentence with status 503. Health reports the data folder as not writable until a save works again.
- Backups: **Back up now** in Settings, `npm run backup`, `npm run restore`, and an automatic daily backup that keeps the newest 10.

- Two saves at the same moment can no longer leave a change on disk that was reported as failed, or erase one reported as saved: after a failed save every save already waiting behind it is refused too, and everything goes back to the last copy that reached the disk. `/api/health` names the files that cannot be saved.
- A data file that is only locked for a moment is read again instead of being treated as damaged, and a damaged file that cannot be moved aside is never overwritten.
- A restore keeps the live activity log and adds a line for the restore, refuses a backup that lists sign-in keys or other files a backup never holds, and says where your old data is if anything goes wrong. A backup that fails part way is removed, and unchanged uploads are linked to the earlier backup instead of copied again.
- The activity download holds every line, not just the newest 10,000. `npm run update` says why `npm ci` failed before it starts Dashed again.
- Checked boxes and range sliders use a deeper orange and a darker track so they are easy to see on every background.

### Audit trail

- Every run, approval, task, agent and settings change, request form link change, received request, backup and recovery is written to a monthly file. Secrets are never written.
- The Activity log in Settings filters by kind and downloads as CSV or JSON lines, and `GET /api/audit` supports `from`, `to`, `kind` and `limit`.

### Upkeep

- `npm run status` shows the version, port, data folder, uptime and process number. `node scripts/dashed.mjs --version` prints the version. `/api/health` adds version, uptime and writable.
- `npm run update` refuses to run over local changes, then pulls, installs, rebuilds and restarts.
- A relative `DASHED_DATA_DIR` is now resolved from where you start Dashed, and an unusable data folder gets a plain message.
- A port held by another program gives a clear message and exit code 3. Logs no longer print twice, are capped at 20 MB a day, and old copies of your Claude Code settings are pruned to the newest 5.
- Skill and plugin discovery now respects `CLAUDE_CONFIG_DIR`. `npm stop` and uninstall remove the launch link.

### Security

- Request form: hidden direction and zero-width characters are removed, one address cannot hold every connection, a real person who sends the form too quickly is asked to wait and try again, the owner keeps a sender's phone numbers in the request, and a cut-off upload is one quiet log line.
- Settings and other input are validated more strictly.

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
