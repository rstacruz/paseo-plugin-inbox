Inbox Panel replaces the Paseo sidebar with an email-style inbox of agents, modeled on t3code's inbox mode. Agents that need you stay at the top; when you are finished with one, settle it.

## Sections

- **Pinned**: agents you pinned. Always on top and never auto-settled; settling one explicitly still moves it to Settled. A pinned agent you snooze moves to Snoozed and returns to Pinned when the snooze ends.
- **Inbox**: agents that finished, failed or are waiting for approval, newest first.
- **Running**: agents that are working and not waiting for you. A 2-second grace period after a turn ends keeps rows from jumping between turns.
- **Snoozed**: agents you snoozed. When the snooze ends they return to the inbox as unread (or back to Pinned if pinned). A failure or approval request wakes them early; simply finishing does not.
- **Settled**: agents you settled, plus read agents with no activity for 7 days. An agent returns to the inbox when it starts running again or needs attention.

Running, Snoozed and Settled are drawers at the bottom of the sidebar. Running starts expanded; Snoozed and Settled start collapsed.

## Finished vs settled

As in t3code, there is no separate "mark as read": settling an agent moves it to Settled. An agent that finished a turn and has not been handled yet shows a green filled dot with how long ago it finished. Opening an agent does not settle it. An unread agent you keep open for 5 seconds (with the window visible) is marked read: its green dot goes away and the row dims, but it stays in the inbox until you settle it. Right-click → Mark as unread undoes it.

Settling is inbox-only: the workspace stays in Paseo. "Archive workspace" in the row menu is the only action here that archives the workspace in Paseo itself.

Settling a running agent queues the settle: it stays in Running (or Pinned, if pinned), keeping its spinner and elapsed time with a settle icon next to the spinner, until the turn ends, then moves to Settled. A failure or approval request cancels the queued settle and returns it to the inbox; Cancel settle in the row menu undoes it while the turn runs, and canceling the turn lets the queued settle land.

## Rows

The first line shows the title on the left and, on the right, an accent pin icon when pinned (click it to unpin) next to a status: Needs you (amber), elapsed time with a spinning icon while running (blue) and a settle icon next to the spinner when a running agent is queued to settle, Failed (red), Woke, or a green filled dot with how long ago it finished while still unread. Without a status it shows how long ago; snoozed rows show only when they wake (Today 21:30, Tomorrow 09:00, Mon 09:00), ordered earliest first. The second line shows the project (with a folder icon) on the left and, when the workspace has a pull request, its state icon and number in the same colour (open green, draft muted, merged purple, closed red) on the right, plus a red icon only when checks are failing; click the PR to open it. In All hosts mode, the host name sits in muted grey with a server icon under the project. The rest of the row opens the workspace. Running and read rows are dimmed so rows that need you stand out. A three-dot menu button sits below the status at the bottom right of each row; it is always visible, including on mobile. When more than one host is configured, host chips above the list filter to a single host; the choice persists on this device.

## Actions

- Press a row's three-dot button, or right-click a row (web and desktop), for a floating menu. Actions are grouped by dividers: triage (Snooze or "Wake now"; Settle, "Move to inbox" in Settled, or "Cancel settle" while a running agent is queued to settle), organisation (Rename, Mark as read/unread, Pin to top/Unpin), links and copies (Open pull request, Copy path, Copy branch name), and an Archive workspace (immediate Paseo archive; it closes a running turn). It closes on a click elsewhere or Escape.
- Rename opens an inline field below the row, prefilled with the current title: Enter or ✓ saves, X cancels, and an empty field restores Paseo's default workspace name. It changes the workspace's title in Paseo itself, not just the inbox label.
- Choosing Snooze shows presets below the row: in 1 hour, in 3 hours, tomorrow 9:00, next Monday 9:00, each with its wake time, plus a custom number of hours or days.
- Settled shows 10 rows at first; the arrow at the bottom shows 25 more each time.
- The bin next to the Settled heading archives everything in that drawer in Paseo itself (two clicks to confirm). Those workspaces leave the inbox and stay in Paseo's Archive view.
- ⌘K has "Inbox Panel: …" commands for the current agent, including Settle, pin and unpin.
- Slash commands: `/snooze 1h|3h|tomorrow|monday|5h|2d` and `/settle`.

## Setup and limits

Enable it under Settings → Sidebar view → Inbox Panel. It works per workspace and covers top-level agents only; subagents and background helpers are left out.

State is kept by the plugin's server side in `~/.paseo/plugin-data/paseo-inbox-panel/state.json` on the daemon host. Apart from the Settled header's archive-all button and the row menu's Rename and Archive workspace actions, it never writes Paseo's workspace data and sends nothing to agent providers or any other service. Events are recorded while no client is open, and state syncs across all connected clients.

Paseo does not distinguish an agent asking a question from one waiting for approval, so both wake a snoozed agent early.

## Credits

Forked from [githubbzxs/paseo-plugin-inbox](https://github.com/githubbzxs/paseo-plugin-inbox), originally by [0xbpsyche](https://github.com/0xbpsyche). The inbox mode is modeled on t3code's inbox.
