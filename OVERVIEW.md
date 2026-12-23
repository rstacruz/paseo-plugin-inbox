Inbox Panel replaces the Paseo sidebar with an email-style inbox of agents, modeled on t3code's inbox mode. Agents that need you stay at the top; when you are done with one, archive it.

## Sections

- **Pinned**: agents you pinned. Always on top and never auto-archived; archiving one explicitly still moves it to Archived.
- **Inbox**: agents that finished, failed or are waiting for approval, newest first.
- **Running**: agents that are working and not waiting for you. A 2-second grace period after a turn ends keeps rows from jumping between turns.
- **Snoozed**: agents you snoozed. When the snooze ends they return to the inbox as unread. A failure or approval request wakes them early; simply finishing does not.
- **Archived**: agents you archived, plus read agents with no activity for 7 days. An agent returns to the inbox when it starts running again or needs attention.

Running, Snoozed and Archived are drawers at the bottom of the sidebar. Running starts expanded; Snoozed and Archived start collapsed.

## Done means archived

As in t3code, there is no separate "mark as read": the ✓ (done) action archives the agent. Opening an agent does not archive it. An unread agent you keep open for 5 seconds (with the window visible) is marked read: its Done status goes away and the row dims, but it stays in the inbox until you press ✓. Right-click → Mark as unread undoes it.

Archiving a running agent queues the archive: it stays in Running (or Pinned, if pinned), keeping its spinner and elapsed time with an archive icon next to the spinner, until the turn ends, then moves to Archived. A failure or approval request cancels the queued archive and returns it to the inbox; Cancel archive in the row menu undoes it while the turn runs, and canceling the turn lets the queued archive land.

## Rows

The first line shows the title on the left and, on the right, an accent pin icon when pinned (click it to unpin) next to a status: Needs you (amber), elapsed time with a spinning icon while running (blue) and an archive icon next to the spinner when a running agent is queued for archive, Failed (red), Woke, or Done (green: finished and not yet handled). Without a status it shows how long ago; snoozed rows show only when they wake (Today 21:30, Tomorrow 09:00, Mon 09:00), ordered earliest first. The second line shows the project (with a folder icon) on the left and, when the workspace has a pull request, its state icon and number in the same colour (open green, draft muted, merged purple, closed red) on the right, plus a red icon only when checks are failing; click the PR to open it. In All hosts mode, the host name sits in muted grey with a server icon under the project. The rest of the row opens the workspace. Running and handled rows are dimmed so rows that need you stand out. A three-dot menu button sits below the status at the bottom right of each row; it is always visible, including on mobile. When more than one host is configured, host chips above the list filter to a single host; the choice persists on this device.

## Actions

- Press a row's three-dot button, or right-click a row (web and desktop), for a floating menu: Snooze (snoozed rows offer "Wake now"), Done (archive) (archived rows offer "Move to inbox"; running rows queued for archive offer "Cancel archive"), Mark as read/unread, Pin to top/Unpin, Open pull request, Copy path, Copy branch name, Archive workspace (immediate Paseo archive; it closes a running turn). It closes on a click elsewhere or Escape.
- Choosing Snooze shows presets below the row: in 1 hour, in 3 hours, tomorrow 9:00, next Monday 9:00, each with its wake time, plus a custom number of hours or days.
- Archived shows 10 rows at first; the arrow at the bottom shows 25 more each time.
- ✓✓ next to the Inbox heading archives everything in the inbox.
- 🗑 next to the Archived heading archives everything in that drawer in Paseo itself (two clicks to confirm). Those workspaces leave the inbox and stay in Paseo's Archive view.
- ⌘K has "Inbox Panel: …" commands for the current agent, including pin and unpin.
- Slash commands: `/snooze 1h|3h|tomorrow|monday|5h|2d` and `/settle`.

## Setup and limits

Enable it under Settings → Sidebar view → Inbox Panel. It works per workspace and covers top-level agents only; subagents and background helpers are left out.

State is kept by the plugin's server side in `~/.paseo/plugin-data/paseo-inbox-panel/state.json` on the daemon host. Apart from the Archived header's archive-all button, it never writes Paseo's agent data and sends nothing to agent providers or any other service. Events are recorded while no client is open, and state syncs across all connected clients.

Paseo does not distinguish an agent asking a question from one waiting for approval, so both wake a snoozed agent early.

## Credits

Forked from [githubbzxs/paseo-plugin-inbox](https://github.com/githubbzxs/paseo-plugin-inbox), originally by [0xbpsyche](https://github.com/0xbpsyche). The inbox mode is modeled on t3code's inbox.
