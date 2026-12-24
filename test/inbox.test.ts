// Run: npm test
import assert from "node:assert/strict";
import type { PluginWorkspaceSnapshot } from "@getpaseo/plugin";
import type { InboxEntry } from "../shared/contract";
import { activityTime, applyOp, customSnoozeUntil, findSnoozePreset, isSettling, isUnread, onAttention, onSnoozeTick, onTurnStart, pullRequestBadge, resolveSnoozePresets, rowStatus, sectionOf, snoozeWakeLabel, sortKey } from "../shared/inbox";

const T0 = Date.parse("2026-11-21T12:00:00Z");
const iso = (t: number) => new Date(t).toISOString();
function ws(over: Partial<PluginWorkspaceSnapshot> = {}): PluginWorkspaceSnapshot {
  return {
    id: "w1",
    status: "done",
    background: false,
    parentAgent: null,
    pinnedAt: null,
    createdAt: iso(T0 - 86400_000),
    lastPromptAt: iso(T0 - 3600_000),
    statusEnteredAt: iso(T0),
    ...over,
  } as unknown as PluginWorkspaceSnapshot;
}

// 1. Finished → unread; opening it (Paseo clears attention, statusEnteredAt resets to now) changes neither unread nor order
{
  let e: InboxEntry = onAttention({}, "finished", T0);
  assert.ok(isUnread(e));
  const opened = ws({ statusEnteredAt: iso(T0 + 60_000) });
  assert.equal(activityTime(opened, e), T0);
  assert.equal(sectionOf(opened, e, undefined, T0 + 60_000), "inbox");
  // 2. Mark read / mark unread
  e = applyOp(e, "read", T0 + 70_000);
  assert.ok(!isUnread(e));
  e = applyOp(e, "unread", T0 + 80_000);
  assert.ok(isUnread(e));
}

// 3. Order: most recently finished first; without a record, the last message time
{
  const a = ws({ id: "a", lastPromptAt: iso(T0 - 5000) });
  const b = ws({ id: "b", lastPromptAt: iso(T0 - 9_000_000) });
  const eb = onAttention({}, "finished", T0);
  assert.ok(sortKey(b, eb, "inbox") > sortKey(a, undefined, "inbox"));
}

// 4. Snooze: finishing does not wake it, failing / waiting for approval does; when due it returns to the inbox unread
{
  const s = applyOp({}, "snooze", T0, T0 + 3600_000);
  assert.equal(sectionOf(ws(), s, undefined, T0 + 1000), "snoozed");
  assert.equal(onAttention(s, "finished", T0 + 1000).snoozedUntil, T0 + 3600_000);
  assert.equal(onAttention(s, "permission", T0 + 1000).snoozedUntil, undefined);
  assert.equal(onSnoozeTick(s, T0 + 1000), null);
  const woke = onSnoozeTick(s, T0 + 3600_001)!;
  assert.ok(isUnread(woke) && woke.woke && woke.returnedAt === T0 + 3600_000);
}

// 4b. Pinned snooze: hidden from Pinned while snoozed; wake returns it to Pinned
{
  const pinned = applyOp({}, "pin", T0);
  const snoozed = applyOp(pinned, "snooze", T0, T0 + 3600_000);
  assert.equal(sectionOf(ws(), snoozed, undefined, T0 + 1000), "snoozed");
  assert.equal(sectionOf(ws({ pinnedAt: iso(T0) }), snoozed, undefined, T0 + 1000), "snoozed");
  const woke = onSnoozeTick(snoozed, T0 + 3600_001)!;
  assert.equal(sectionOf(ws(), woke, undefined, T0 + 3600_001), "pinned");
  assert.equal(sectionOf(ws({ pinnedAt: iso(T0) }), applyOp({}, "snooze", T0, T0 + 3600_000), undefined, T0 + 1000), "snoozed");
}

// 5. Settled: running again returns it to the inbox; settling a running agent lands when the turn finishes; failure or approval returns to the inbox
{
  const s = applyOp({}, "settle", T0);
  const running = ws({ status: "running" });
  assert.equal(sectionOf(ws(), s, undefined, T0), "settled");
  assert.equal(sectionOf(running, s, undefined, T0), "working");
  assert.ok(isSettling(running, s));
  assert.ok(!isSettling(ws(), s));
  assert.equal(onTurnStart(s).settledAt, undefined);
  // Completed turn: keeps the settle, not unread.
  const finished = onAttention(s, "finished", T0 + 1);
  assert.equal(finished.settledAt, T0);
  assert.ok(!isUnread(finished));
  assert.equal(sectionOf(ws(), finished, undefined, T0 + 1), "settled");
  // The 2-second grace period does not delay an explicit settle.
  assert.equal(sectionOf(ws(), s, T0 - 500, T0), "settled");
  // Failure or an approval request cancels the queued settle and returns to the inbox.
  const failed = onAttention(s, "failed", T0 + 1);
  assert.ok(isUnread(failed));
  assert.equal(sectionOf(ws(), failed, undefined, T0 + 1), "inbox");
  assert.equal(sectionOf(ws({ status: "needs_input" }), onAttention(s, "permission", T0 + 1), undefined, T0 + 1), "inbox");
}

// 6. Read and idle for 7 days → auto-settled; agents that need you are not; pinned wins unless explicitly settled
{
  const old = ws({ lastPromptAt: iso(T0 - 8 * 86400_000), createdAt: iso(T0 - 9 * 86400_000) });
  assert.equal(sectionOf(old, undefined, undefined, T0), "settled");
  assert.equal(sectionOf({ ...old, status: "needs_input" } as PluginWorkspaceSnapshot, undefined, undefined, T0), "inbox");
  const pinned = applyOp({}, "pin", T0);
  assert.equal(sectionOf(old, pinned, undefined, T0), "pinned");
  const settledPinned = applyOp(pinned, "settle", T0);
  assert.equal(sectionOf(old, settledPinned, undefined, T0), "settled");
  assert.equal(sectionOf(ws({ status: "running" }), settledPinned, undefined, T0), "pinned");
  assert.equal(sectionOf(ws({ status: "done" }), settledPinned, undefined, T0), "settled");
  // Pinning a settled agent returns it to Pinned (unpinning it leaves it settled).
  const unpinned = applyOp(settledPinned, "unpin", T0);
  assert.equal(sectionOf(old, unpinned, undefined, T0), "settled");
  assert.equal(sectionOf(old, applyOp(unpinned, "pin", T0), undefined, T0), "pinned");
}

// 7. Snooze presets: sorted by wake time; next Monday 9:00; custom hours / days
{
  const morning = new Date(2026, 10, 21, 10, 0).getTime(); // Saturday 10:00
  assert.deepEqual(resolveSnoozePresets(morning).map((p) => p.id), ["after-60", "after-180", "at-tomorrow", "at-monday"]);
  const monday = findSnoozePreset("monday", morning)!;
  assert.equal(new Date(monday.until).getDay(), 1);
  assert.equal(new Date(monday.until).getHours(), 9);
  assert.equal(findSnoozePreset("5h", morning)!.until, morning + 5 * 3600_000);
  assert.equal(findSnoozePreset("2d", morning)!.until, morning + 2 * 86400_000);
  assert.equal(findSnoozePreset("1h", morning)!.id, "after-60");
  assert.equal(customSnoozeUntil(1.5, "hour", morning), morning + 5400_000);
  assert.equal(snoozeWakeLabel(morning + 45 * 60_000, morning), "Today 10:45");
  assert.equal(snoozeWakeLabel(findSnoozePreset("tomorrow", morning)!.until, morning), "Tomorrow 09:00");
  assert.equal(snoozeWakeLabel(monday.until, morning), "Mon 09:00");
  assert.equal(snoozeWakeLabel(morning + 10 * 86400_000, morning), "12-01 10:00");
  // Snoozed rows show only the wake time, even when unread; earliest wake sorts first
  const sz = applyOp({ unreadAt: morning }, "snooze", morning, morning + 3600_000);
  assert.equal(rowStatus(ws(), sz, "snoozed", morning), null);
  assert.ok(sortKey(ws(), sz, "snoozed") > sortKey(ws(), applyOp({}, "snooze", morning, morning + 7200_000), "snoozed"));
}

// 8. Status: needs you comes first; finished and unread shows a filled dot with the time; read shows none; a queued settle keeps the running timer and adds a settle mark
{
  assert.equal(rowStatus(ws({ status: "needs_input" }), undefined, "inbox", T0)?.text, "Needs you");
  assert.equal(rowStatus(ws({ status: "running", statusEnteredAt: iso(T0 - 29_000) }), undefined, "working", T0)?.text, "29s");
  const settling = rowStatus(ws({ status: "running", statusEnteredAt: iso(T0 - 29_000) }), applyOp({}, "settle", T0), "working", T0);
  assert.equal(settling?.text, "29s");
  assert.equal(settling?.icon, "LoaderCircle");
  assert.ok(settling?.spin);
  assert.equal(settling?.extraIcon, "Check");
  assert.equal(settling?.extraTone, "finished");
  const e = onAttention({}, "finished", T0);
  const finished = rowStatus(ws(), e, "inbox", T0);
  assert.equal(finished?.text, "now");
  assert.equal(finished?.tone, "finished");
  assert.ok(finished?.dot);
  assert.equal(finished?.icon, undefined);
  assert.equal(rowStatus(ws(), e, "inbox", T0 + 5 * 60_000)?.text, "5m");
  assert.equal(rowStatus(ws(), applyOp(e, "read", T0 + 1), "inbox", T0 + 1), null);
}

// 9. Pull request badge: state icon by lifecycle; CI result only while the PR is open
{
  const pr = { number: 18626, url: "https://x/pr/18626", state: "OPEN", isMerged: false };
  assert.equal(pullRequestBadge(null), null);
  assert.equal(pullRequestBadge(pr)?.icon, "GitPullRequest");
  assert.equal(pullRequestBadge(pr)?.checks, null);
  assert.equal(pullRequestBadge({ ...pr, checksStatus: "failure" })?.checks?.icon, "CircleX");
  assert.equal(pullRequestBadge({ ...pr, checksStatus: "none" })?.checks, null);
  assert.equal(pullRequestBadge({ ...pr, isDraft: true, checksStatus: "pending" })?.icon, "GitPullRequestDraft");
  assert.equal(pullRequestBadge({ ...pr, state: "MERGED", isMerged: true, checksStatus: "success" })?.checks, null);
  assert.equal(pullRequestBadge({ ...pr, state: "closed" })?.icon, "GitPullRequestClosed");
}

console.log("All inbox logic tests passed");
