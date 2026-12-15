# Changelog

## 1.2.0 - Schedules, results, alerts, limits and project memory

This release adds five things: schedules for work that repeats, results that come back to the task, alerts when you are away, spending limits with a weekly report, and project memory. Each is described below.

### Project memory

- Tasks, then Projects (or "projects" in the command bar): a project has a name, the task categories and work folders it covers, and a notes page with Goals, Decisions, People, Do and don't, and Learned. The page is a calm Markdown editor with a preview. The last 20 versions are kept and any can be restored; the page it replaces is kept too, so a restore can be undone.
- Every run for a task in one of those categories, or inside one of those folders, gets the notes in its prompt, marked as your own notes and cut to 8,000 characters. When it is too long the oldest Learned lines are left out first, with a note saying so. A task can also name its project; the task form picks the one that covers its category.
- Agents can only suggest. The new remember_for_project tool puts an item in Needs you ("<Agent> wants to remember for <project>: ...") with Keep, Edit and Discard. Keep adds the line to Learned with the date and the run. Runs that started from text you did not write (requests, chains, schedules) get the notes too, but they can never change them without your yes.
- Notes are stored as plain Markdown files in the data folder, so they are included in backups and restores. Dashed never writes into your work folders, and Claude Code still reads CLAUDE.md there. The activity log records projects created, changed and restored, and lines kept or discarded.

### Review fixes for schedules and results

- The morning briefing saves from the Schedules dialog (time and days only; it follows Autopilot) and Sunday survives a Settings save.
- A chain reports once on its task, from its last step. Stopped and interrupted runs leave a failed result with Try again; a restart settles schedules left on started. Accept and Try again wait while an agent is still working.
- Review items follow every task change. Result text shows Markdown. Skipped runs are counted, clocks that were ahead are put right, the slot is saved before a run starts, and one Dashed per data folder runs the schedules. The briefing keeps its same-day catch-up (settings default).
- Home: Coming up has padding and one line per schedule; the plan card shows runs today by agent when no limits apply.

### F3 and F4 re-review round

- Held runs share the allowance: each run let go reserves its cap against what is left, one at a time, and the reservation is settled when its turn ends. Ten runs held over midnight with $1 left never reserve more than $1 between them.
- A limit counts as reached when what is left rounds to nothing at the cent, so "allowed to start" never means an allowance of $0.00. Such a run is held, not run uncapped. Start anyway covers one turn and is capped at the agent budget, a smaller schedule budget, or the smallest money limit set aside; the session carrying on by itself is checked again.
- The spending ledger is written at shutdown, a failed save is tried again, and an unreadable ledger file is rebuilt from the runs with the damaged copy kept. Held runs are saved one save after another, and a held run whose agent was deleted while Dashed was closed is dropped with a note in Needs you and a line in the activity log.
- Alerts: addresses on this computer are refused over https as well as http, 0.0.0.0 and link-local or metadata addresses always, and a name is resolved at send time with every address checked. Addresses on your own network work over http or https. The token variable name must start with NTFY_.
- The plan card header no longer breaks in the middle of a phrase on a phone.

### F3 and F4 review round

- Start anyway and Run now on a schedule really start the run (they are no longer held again). Send back from Needs you, the command bar (once the agent is known), the morning briefing, request-desk triage and keep-working continuations all go through the limits.
- Held runs survive a restart and start by themselves even after "Keep waiting". Spend comes from a daily ledger, counted on the day it was spent. With no allowance left, work Dashed carries on by itself rests instead of running uncapped; held runs are let go one at a time.
- Alert details never include text from requests or the tracker, links and mentions are removed, and Slack and Teams markup is escaped. A token variable for another service is refused, and a message to a port on this computer needs DASHED_ALERTS_LOOPBACK=1. Alert state changes are queued so no count is lost.
- On-request reports no longer push weekly ones out. Report counts are de-duplicated and tokens come from the audit trail.

### Alerts when you are away

- Settings, then Alerts: ntfy, Teams, Slack and generic webhook channels, five switchable events, quiet hours with one summary at the end, retries with a 10 second limit, a per-channel test button and the last failure shown under the channel. Off by default.
- By default a message names only the kind of thing and the agent. Details are a separate switch, are cleaned of keys and personal details and cut to 200 characters. Webhook addresses are stored in the data folder and shown masked; an ntfy token is read from an environment variable and never stored.

### Spending limits and the weekly report

- Settings, then Limits: daily and monthly limits, a daily limit per agent, a plan guard (90 percent by default) and quiet hours. Every way a run can start is checked in one place. Your own starts ask "Start anyway?" and are audited; Dashed's own starts are held as a Needs you item and start by themselves when the limit allows. A run never gets more budget than the smallest of the agent budget, the schedule budget and what is left of the day and month.
- Home shows a Spending card. The Reports dialog (Home and the command bar) holds a weekly report made every Monday at 8:00 or on request, kept for 52 weeks, downloadable as Markdown.
- The Claude plan usage card on Home now says once, in one sentence, when your sign-in has no plan limits, and never shows a percentage beside it.

### Schedules

- Agents, then Schedules, adds work that starts by itself: pick an agent, the words it is given, the days and the time, and an optional spend limit. The Morning briefing is the first one. Run now starts one at once without changing its usual times.
- Nothing starts while Autopilot is off, switching a schedule on never starts it straight away, and a missed time catches up only when it is less than six hours old. A schedule can also create a task for each run.
- Home shows the next few under Coming up.

### Results come back to the task

- When a run that belongs to a task finishes, the task keeps a Result: the agent's answer (with Show all for a long one), the files it wrote, the run and the time. The task card shows Result ready, or Sent back, or Run failed.
- The task moves to the status you have called review (a Waiting status with review in its name). If you have none it stays where it is and says Ready for review.
- Accept moves the task to your first finished status. Send back needs a note and carries on the same agent session with it; the task shows Sent back until the next result arrives. Both are recorded in the activity log.
- Needs you gets a "Review: task" item for each result, answered with the same two buttons. It goes if you delete the task or finish it another way.
- A failed run shows its error with Try again. A run started from the command bar has Save as task in its drawer.

## Unreleased - QA fixes

### Speed

- Long lists are windowed: the task board columns and the task list draw only the cards near the visible part, so 500 tasks open with about 1,700 page elements instead of tens of thousands, and typing in search or switching views no longer freezes the page. Each column and the list is one tab stop; arrow keys, J and K move between cards, Enter steps into a card and Escape steps back out.
- The three.js office floor and the heavier views load only when they are opened. The first download falls from about 2.0 MB to 0.85 MB of script.
- The built files are compressed ahead of time (`.br` and `.gz` next to each file) and served to browsers that accept them.

### Accessibility

- Focus rings and form control borders now meet 3 to 1 contrast on the page and on white, and the toggle keeps the same off colour.
- Opening a dialog from a button returns focus to that button on Escape, the shortcuts dialog no longer lets Tab leave it, drawer and dialog headings sit in a proper outline, and every view has one main heading.
- With reduced motion switched on, drawers and dialogs appear without sliding and the office floor stops redrawing when nothing changes.
- Clearer names for the agent table buttons, the usage meters and the activity list.

### Review fixes

- A page or dialog that fails to load shows a calm message with a Reload Dashed button, after one automatic reload that cannot loop. A missing built file now answers 404 instead of the app shell, and a compressed copy older than its original is never served.
- Board cards report their place ("3 of 40") and the task list reports its row count, even though only nearby rows are drawn.
- Turning Autopilot on in the same minute as the triage time runs nothing; Settings has a Run now button beside the next briefing time.
- Focus goes to the next card when the focused card is moved, deleted or filtered out. A card dropped in another column no longer stays pinned.

### Fixes

- Each view has its own address (`#/home`, `#/tasks` and so on), so Back, Forward and a refresh keep you where you were.
- Closing or deleting a request takes its waiting dispatch item out of Needs you.
- A chain run that has ended is no longer shown as running again by a late update.
- Plan usage no longer shows a percentage and "Plan limits do not apply" together.
- Turning Autopilot on never runs anything straight away. Settings shows when the next briefing is due and has a separate Run the briefing now button.
- The recovery notice is hidden until the welcome is finished, then shown.
- A folder on another computer gets its own message in the welcome. Column labels say "1 task".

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
