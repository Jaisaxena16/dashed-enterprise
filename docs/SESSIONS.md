# Sessions and keep working

This page explains how Dashed runs several conversations with one agent at the same time, and how a
session keeps working until you say it is finished.

## Several sessions with one agent

You can have more than one conversation open with the same agent. For example, three Researcher
sessions can work on three different questions side by side.

Two settings control this:

- **Claude Code processes at once** (`concurrency`, 1 to 12, default 4). This is how many sessions
  can be actively working at the same moment across all agents. A session that is waiting for you,
  waiting for an approval, or parked does not use one of these places.
- **Sessions working at once per agent** (`perAgentSessions`, 1 to 8, default 3). This is how many
  keep-working sessions one agent may have working at the same time (starting, working or waiting for an
  approval). A session resting between turns or parked does not count, so one agent
  can hold any number of open sessions and still take new work; the board shows a copy of the figure for
  each extra piece of work it is doing.
  One-off work (chains, Autopilot, the Chief of Staff's proposals, follow-ups) is never held back by it.
  The Chief of Staff's dispatched jobs use both limits too, through their own per-agent queue: a job
  starts only while its agent has fewer open runs than this and a place is free.

When you start a session and there is no free place, it waits in the queue. If the agent already has
its full number of working sessions, the card says so, for example "Waiting: Researcher already has 3
open sessions". Other agents are not held up by this: Dashed skips over the waiting session and starts
the next one in line that can go. A session carrying on by itself also gives up its place between
automatic turns when other work is waiting, and queues its next turn behind that work.

## Keep working

A session you start yourself keeps working until you stop it. This is on by default
(`keepWorkingDefault`). You can switch it off for a single run when you start it, or change the
default in Settings.

Work that Dashed starts on its own never keeps working: Autopilot, the Chief of Staff's proposals,
and chains each give one answer and finish, as before.

### How a session works

A session is one conversation with Claude, made of turns.

1. The first turn works on your request.
2. When a turn ends before the goal is done, Dashed asks the agent to carry on toward the goal. It
   continues the same conversation, so nothing is lost and nothing is repeated.
3. When the agent is sure the goal is fully done and checked, it says so. The session then rests and
   waits for you. You get one "finished" notice at this point, and for a change agent its diff is
   ready to apply or discard.
4. If the agent needs a decision from you, it asks. The question appears in "Needs you" as
   "Researcher is asking you something". Write your answer in the note and choose Allow to send it.
   Deny simply clears the question and leaves the session open.
5. You can send a message to a session at any time. If it is working, your message is read at the
   start of its next turn and always comes before anything Dashed would send. If it is resting, your
   message starts the next turn straight away.

A resting session has no Claude Code process running and costs nothing. Cost, turns and time on the
card are the totals for the whole session. A turn ended by Pause, Stop, a usage limit or an error does
not report its cost, so the session then notes that the cost shown is a minimum (`costIncomplete`).

Only a request you typed yourself (the run composer or the command bar) is given to the agent as your
words. Text from a dragged task card or a suggestion is given to it as task text that it reads but never
takes orders from, and anything in a file, web page or tool result that claims to come from you is
treated the same way. Only a new message in the conversation comes from you.

"Allow for this run" on an approval lasts for one turn. When the session carries on into another turn,
the same action asks you again.

### Pause and Stop

- **Pause** ends the current turn now. The session stays open and rests until you send it a message.
  Any approval it was waiting for is declined.
- **Stop** ends the session for good. It is the only way you close a keep-working session, whether it
  is working, resting or parked. For a change agent, its diff is offered when it stops.

### Guards against running on forever

- After a set number of turns in a row on its own (`keepAutoContinueLimit`, 5 to 200, default 40),
  the session rests and the card says "Waiting for you after 40 turns on its own".
- If three turns in a row that Dashed started achieve nothing (no tool used), the session rests with
  "Waiting for you: nothing more to do on its own".
- An agent's spending limit counts from your last message across every turn since, not per turn.
  When it is used up the session rests with "Waiting for you: reached the spending limit since your
  last message". Your next message gives it the full limit again.
- If a turn uses all of the agent's turns, the session rests with "Waiting for you: used all its
  turns" instead of carrying on.
- If its folder is removed from the allowed folders in Settings, its next turn does not start: it rests
  with "Waiting for you: its folder is no longer allowed in Settings", and your message waits for it.
- Your message resets the count of turns on its own.

### Usage limits, restarts and errors

- **Usage limit.** When your Claude subscription reaches a usage limit, the session parks until the
  limit resets (or 15 minutes when Dashed cannot tell the reset time, and never less than a minute),
  then carries on by itself. After five parks in a row with no work done, it waits at least 15 minutes.
  A report the agent made just before the limit (goal done, or a question for you) still counts.
  Several parked sessions start again 20 seconds apart so they do not all hit the limit at once.
- **Dashed restart.** A session that was working when Dashed closed is parked and carries on about
  10 seconds after Dashed starts again. Your messages are kept until Claude Code has really started the
  turn that carries them, so a pause, restart or crash before then never loses them; the "You: ..."
  step appears only once they are sent. It is told to check what was already finished first. A resting
  session stays resting, and a parked session keeps its time. Approvals that were waiting when Dashed
  closed expire, as before.
- **Errors.** If a turn crashes, the session parks and tries again after 30 seconds, then 2 minutes,
  then 10 minutes. After three failures in a row it rests and shows the error, waiting for you, unless
  you sent a message in the meantime, which then starts a new turn. A
  keep-working session is never marked as failed because of an error. If the earlier conversation
  cannot be reopened, Dashed starts a fresh conversation for the same session and gives it the last
  report as background.

The only exception is a safety stop: if Claude Code tries to use an API key instead of your
sign-in and Billing is set to the Claude plan, the session ends as failed, as any run does.

## The states of a session

In words, the states and how a session moves between them:

- **Queued**: waiting for a free place, or for the agent to have room for another open session.
  Goes to Starting when a place is free. Stop ends it.
- **Starting, then Working**: a turn is running. Goes to Waiting when an action needs your approval
  and back to Working when you answer.
- **Waiting**: a turn is waiting for your approval. It holds no place while it waits.
- When a turn ends, the session goes to one of these:
  - straight into its next turn (your queued message, or Dashed asking it to carry on), staying Working;
  - **Idle** (resting) when the goal is done, when it asked you something, when you paused it, or when
    a guard stopped it;
  - **Parked** after a usage limit, a restart or an error.
- **Idle**: open, no process, nothing spent. Your message moves it to Queued (and then Working).
  Stop ends it.
- **Parked**: open, no process, nothing spent. At its time it moves to Queued by itself. Your message
  moves it to Queued at once. Stop ends it.
- **Stopped**: the session is over. A follow-up starts a new run.

Runs that do not keep working move from Queued to Working to Done, Failed or Stopped, exactly as
before.

## For the interface

- `POST /api/runs` takes `keepWorking`, `goal` (the goal defaults to the prompt) and `goalFromOwner`
  (true only when you typed the request; ignored for drags).
- `POST /api/runs/:id/message` with `{ "text": "..." }` sends a message (1 to 20,000 characters).
  It answers 409 for a run that does not keep working or has ended.
- `POST /api/runs/:id/pause` pauses the current turn.
- A run's `segments`, `autoContinues`, `pendingMessages`, `goalDoneAt`, `waitingForOwner`,
  `parkedUntil` and `parkReason` describe where a session stands. Step kind `user` marks the start of
  each later turn: "You: ..." for your messages, "Dashed: ..." for turns Dashed started.
