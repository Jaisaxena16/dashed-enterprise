# Windows, Mac and Linux

Dashed runs on all three. Every difference between them lives in one file, `server/platform.ts`. The page has a small
counterpart, `web/src/platform.ts`, that only chooses the words and examples shown to you ("Show in Finder" or "Show in
File Explorer", an example folder).

## Where Dashed keeps its data

| System | Data folder |
| --- | --- |
| Windows | `%LOCALAPPDATA%\dashed-app` |
| Mac | `~/Library/Application Support/dashed-app` |
| Linux | `$XDG_DATA_HOME/dashed-app`, or `~/.local/share/dashed-app` when `XDG_DATA_HOME` is not set to a full path |

A copy started on another port uses `dashed-app-<port>` instead. The folder holds the launch link (`launch.url`), the logs,
the session token, the run outputs and the `port` file described below. Settings shows the folder for your system.

How it grows:

- Daily logs (`logs/dashed-YYYY-MM-DD.log`) are kept for 30 days, then removed when Dashed starts or once a day. `logs/server.log` from `npm start` is rotated at 5 MB.
- Uploads are limited per file (Settings, 500 MB by default) but not in total. Remove files you no longer need from a task's attachments when the folder grows.
- Requests are kept in `requests.json`. Past 1,000, the oldest closed requests are removed. Requests that are never closed stay, so close finished ones from time to time.

## Secrets: the `env` file on Mac and Linux

On Windows, Dashed reads the optional `NOTION_TOKEN` (only needed if you connect Notion) from your user environment variables
(the registry) when it is not already set.

On Mac and Linux there is no such place, so Dashed reads an optional file, `<data folder>/env`, with one `NAME=value` per
line:

```
NOTION_TOKEN=your-token
ANTHROPIC_API_KEY=your-key
```

- Only these two names are read. Anything else in the file is ignored.
- A value already set in the environment Dashed started with is never replaced.
- **The file must be readable by you alone** (mode 600). If other people can read it, or it belongs to another user,
  Dashed skips it and writes a warning with the fix: `chmod 600 "<data folder>/env"`.
- Lines starting with `#`, blank lines, an `export ` prefix and quotes around a value are accepted.

## Stopping a run

Dashed stops a run and everything it started.

- **Windows:** `taskkill /T /F` on the process.
- **Mac and Linux:** each Claude process leads its own process group. Dashed sends it a polite stop (SIGTERM), waits up to
  three seconds, then forces it (SIGKILL).

If Dashed itself is restarted while a run was going, it looks for the leftover process before cleaning up. A process counts
as Dashed's only when its name is `claude` (`claude.exe` on Windows) and its start time matches the run. If the name or the
start time cannot be read, Dashed treats the process as not its own and leaves it alone.

## Opening things

| Action | Windows | Mac | Linux |
| --- | --- | --- | --- |
| Open the launch link | `explorer.exe` | `open` | `xdg-open` |
| Show an output file | Explorer, file selected | Finder, file selected | the folder that holds it, in your file manager |
| Open a folder in VS Code | `Code.exe` | `code` inside the app | `code` in `/usr/bin`, `/usr/local/bin`, `/snap/bin` or `~/.local/bin` |

Linux needs `xdg-open` (package `xdg-utils`) for these to work. Without it Dashed still runs; the buttons say it could not
open the item.

## The session hook

The session hook (`scripts/session-hook.mjs`) finds Dashed by itself. It reads the token from `hook.token` in the data
folder and the port from the `port` file next to it, which Dashed writes when it starts and removes when it stops. When
the file is missing or does not hold a port it uses 4650. On Mac and Linux the hook command written into Claude Code's
`settings.json` names the exact `node` that runs Dashed, so it still works when Claude Code starts with a shorter path.

## Paths you type

A folder must be a full local path for the system Dashed runs on: `C:\Users\you\projects` on Windows, `/Users/you/projects`
on Mac, `/home/you/projects` on Linux. `~` means your home folder. Network paths (`\\server\share`) are refused on Windows.
Upper and lower case count as different on Linux and as the same on Windows and Mac.

## Dates and numbers

Dashed formats dates and numbers with your computer's own region settings. Nothing is fixed to one country.

## Known limits

- **Mac file names ignore case.** Dashed treats `/Users/me/Work` and `/Users/me/work` as the same folder on Mac, as the default
  Mac volume does. A Mac volume formatted case-sensitive is treated the same way, so two folders that differ only in case are
  not told apart there.
- **The session hook is pinned to one Node.** On Mac and Linux the hook command in Claude Code's `settings.json` names the
  exact `node` that ran Dashed when you installed the hook. If you later change your Node installation (a version manager
  switch, an upgrade that moves it), press Install again in Settings to refresh the path.

## Closing the terminal

On Mac and Linux, closing the terminal window that started Dashed (SIGHUP), Ctrl+C and a normal stop all run the same orderly
shutdown, which also stops the Claude processes it started. The data folder is created readable by you alone (mode 700).

