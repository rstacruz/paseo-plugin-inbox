/**
 * Generates demo/inbox-panel-demo.html and demo/catalogue.html from one fixture.
 *
 * The fixture workspaces and inbox entries are typed against the real Paseo
 * snapshot and contract types, and the pages compute sections, ordering,
 * statuses, PR badges, wake labels and relative times with the real shared
 * helpers from shared/inbox. Layout and CSS are a parallel HTML rendering of
 * the React Native sidebar (host theme tokens are not defined in this repo);
 * test/demo.test.ts guards the visible labels against client/sidebar.tsx and
 * shared/inbox.ts.
 *
 * Run: npx tsx demo/render.ts   (rewrites both HTML files)
 */
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { PluginWorkspaceSnapshot } from "@getpaseo/plugin";
import type { InboxEntry, InboxStateMap } from "../shared/contract";
import {
  SECTION_ORDER,
  activityTime,
  applyOp,
  onAttention,
  onSnoozeTick,
  pullRequestBadge,
  recedes,
  relativeTime,
  resolveSnoozePresets,
  rowStatus,
  sectionOf,
  snoozeWakeLabel,
  sortKey,
  type PullRequestBadge,
  type PullRequestInfo,
  type Section,
} from "../shared/inbox";

/** Fixed "now" so generated pages and PNG renders are deterministic. */
export const NOW = Date.parse("2026-12-23T12:00:00.000Z");
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const ago = (ms: number) => new Date(NOW - ms).toISOString();

const HOSTS = [
  { serverId: "local", label: "Laptop", status: "online" as const },
  { serverId: "studio", label: "Studio", status: "online" as const },
];

const SECTION_TITLE: Record<Section, string> = {
  pinned: "Pinned",
  inbox: "Inbox",
  working: "Running",
  snoozed: "Snoozed",
  settled: "Archived",
};

const SHELVES: readonly Section[] = ["working", "snoozed", "settled"];

function makeWs(
  id: string,
  title: string,
  project: string,
  hostId: string,
  over: Partial<PluginWorkspaceSnapshot> = {},
) {
  const base: PluginWorkspaceSnapshot = {
    ref: { kind: "workspace", key: `workspace:${id}`, hostId, id },
    hostId,
    project: { kind: "project", key: `project:${project}`, hostId, id: project },
    pinnedAt: null,
    labels: [],
    background: false,
    branch: "main",
    createdAt: ago(3 * DAY),
    lastPromptAt: ago(2 * HOUR),
    parentAgent: null,
    indicator: "done",
    indicatorLabel: null,
    id,
    projectId: project,
    projectDisplayName: project,
    projectRootPath: `/home/user/projects/${project}`,
    directory: `/home/user/projects/${project}`,
    projectKind: "git",
    kind: "checkout",
    name: id,
    title,
    status: "done",
    statusEnteredAt: ago(2 * HOUR),
    archivingAt: null,
    diffStat: null,
  };
  return { ...base, ...over };
}

interface Fixture {
  workspaces: readonly PluginWorkspaceSnapshot[];
  state: InboxStateMap;
  badges: Readonly<Record<string, PullRequestBadge | null>>;
  hosts: typeof HOSTS;
}

const workspaces: PluginWorkspaceSnapshot[] = [];
const state: InboxStateMap = {};
const badges: Record<string, PullRequestBadge | null> = {};

function add(
  ws: PluginWorkspaceSnapshot,
  entry?: InboxEntry,
  pr?: PullRequestInfo | null,
) {
  workspaces.push(ws);
  if (entry) state[ws.id] = entry;
  badges[ws.id] = pullRequestBadge(pr);
}

// Pinned: read and pinned long ago, so it shows a relative time instead of a status.
add(
  makeWs("release-checklist", "Release checklist for v2.4", "web-app", "local", {
    lastPromptAt: ago(2 * HOUR),
    statusEnteredAt: ago(2 * HOUR),
  }),
  applyOp(applyOp(onAttention({}, "finished", NOW - 2 * HOUR), "read", NOW - HOUR), "pin", NOW - DAY),
);

// Inbox: one of every status, sorted by the shared sortKey (newest activity first).
add(
  makeWs("rate-limit", "Add rate limiting to the upload endpoint", "api-server", "local", {
    statusEnteredAt: ago(12 * MINUTE),
    lastPromptAt: ago(25 * MINUTE),
  }),
  onAttention({}, "finished", NOW - 12 * MINUTE),
  {
    number: 128,
    url: "https://github.com/acme/api-server/pull/128",
    state: "OPEN",
    isMerged: false,
    checksStatus: "success",
  },
);
add(
  makeWs("orders-migration", "Approve migration for the orders table", "api-server", "local", {
    status: "needs_input",
    statusEnteredAt: ago(20 * MINUTE),
    lastPromptAt: ago(28 * MINUTE),
  }),
  onAttention({}, "permission", NOW - 20 * MINUTE),
);
add(
  makeWs("login-test", "Fix flaky login test on Android", "mobile", "studio", {
    status: "failed",
    statusEnteredAt: ago(45 * MINUTE),
    lastPromptAt: ago(45 * MINUTE),
  }),
  onAttention({}, "failed", NOW - 45 * MINUTE),
  {
    number: 57,
    url: "https://github.com/acme/mobile/pull/57",
    state: "OPEN",
    isMerged: false,
    checksStatus: "failure",
  },
);
// A snoozed agent that woke back into the inbox: status "Woke", from the real snooze tick.
const wokeEntry = onSnoozeTick(
  applyOp({}, "snooze", NOW - 10 * HOUR, NOW - 2 * HOUR),
  NOW - 2 * HOUR,
);
if (wokeEntry) {
  add(
    makeWs("getting-started", "Rewrite the getting-started guide", "docs", "studio", {
      statusEnteredAt: ago(2 * HOUR),
      lastPromptAt: ago(9 * HOUR),
    }),
    wokeEntry,
  );
}
add(
  makeWs("rate-limit-docs", "Document rate-limit behavior in the API guide", "api-server", "local", {
    statusEnteredAt: ago(6 * HOUR),
    lastPromptAt: ago(6 * HOUR),
  }),
  applyOp(onAttention({}, "finished", NOW - 6 * HOUR), "read", NOW - 5 * HOUR),
  {
    number: 119,
    url: "https://github.com/acme/api-server/pull/119",
    state: "MERGED",
    isMerged: true,
  },
);

// Running: the spinner and elapsed time come from rowStatus().
add(
  makeWs("dark-mode", "Dark mode for the settings page", "web-app", "local", {
    status: "running",
    statusEnteredAt: ago(42_000),
    lastPromptAt: ago(60_000),
  }),
);
add(
  makeWs("postgres-17", "Upgrade Postgres to 17 in staging", "infra", "studio", {
    status: "running",
    statusEnteredAt: ago(6 * MINUTE),
    lastPromptAt: ago(8 * MINUTE),
  }),
);

// Snoozed: wake times from the real presets, ordered earliest first.
const presets = resolveSnoozePresets(NOW);
const tomorrowPreset = presets.find((p) => p.id === "at-tomorrow") ?? presets[presets.length - 1];
const mondayPreset = presets.find((p) => p.id === "at-monday") ?? presets[presets.length - 1];
if (tomorrowPreset && mondayPreset) {
  add(
    makeWs("broken-links", "Audit broken links in the handbook", "docs", "studio", {
      lastPromptAt: ago(4 * HOUR),
      statusEnteredAt: ago(4 * HOUR),
    }),
    applyOp({}, "snooze", NOW - 3 * HOUR, tomorrowPreset.until),
  );
  add(
    makeWs("billing-webhooks", "Refactor billing webhooks", "api-server", "local", {
      lastPromptAt: ago(7 * HOUR),
      statusEnteredAt: ago(7 * HOUR),
    }),
    applyOp({}, "snooze", NOW - 5 * HOUR, mondayPreset.until),
  );
}

// Archived: settle from oldest to newest so the drawer's settledAt ordering is exercised.
const ARCHIVED = [
  ["archived-release-notes", "Summarize weekly release notes", "web-app", 1],
  ["archived-flags", "Clean up unused feature flags", "api-server", 3],
  ["archived-error-docs", "Update API error docs", "docs", 5],
  ["archived-ci-keys", "Migrate CI cache keys", "infra", 8],
  ["archived-snapshots", "Trim old staging snapshots", "infra", 12],
  ["archived-timeout", "Investigate intermittent timeout", "api-server", 18],
  ["archived-node", "Bump Node to 24 in tooling", "web-app", 24],
  ["archived-rollback", "Document deploy rollback steps", "docs", 30],
  ["archived-auth", "Remove legacy auth adapter", "api-server", 38],
  ["archived-lockfile", "Refresh dependency lockfile", "web-app", 48],
  ["archived-billing-smoke", "Add smoke test for billing", "api-server", 60],
  ["archived-status-page", "Retire the old status page", "docs", 72],
] as const;

for (const [id, title, project, hours] of ARCHIVED) {
  const settled = NOW - hours * HOUR;
  add(
    makeWs(id, title, project, hours % 2 === 0 ? "local" : "studio", {
      lastPromptAt: new Date(settled - 10 * MINUTE).toISOString(),
      statusEnteredAt: new Date(settled).toISOString(),
    }),
    applyOp(onAttention({}, "finished", settled), "settle", settled),
  );
}

export const fixture: Fixture = { workspaces, state, badges, hosts: HOSTS };

export interface SectionRow {
  ws: PluginWorkspaceSnapshot;
  entry: InboxEntry | undefined;
}

export type OrderedSections = Record<Section, SectionRow[]>;

/** Group fixture workspaces with the real sectionOf/sortKey rules. */
export function orderedSections(fx: Fixture, now = NOW) {
  const out: OrderedSections = { pinned: [], inbox: [], working: [], snoozed: [], settled: [] };
  for (const ws of fx.workspaces) {
    const entry = fx.state[ws.id];
    const section = sectionOf(ws, entry, undefined, now);
    out[section].push({ ws, entry });
  }
  for (const section of SECTION_ORDER) {
    out[section].sort((a, b) => sortKey(b.ws, b.entry, section) - sortKey(a.ws, a.entry, section));
  }
  return out;
}

export interface RowFlags {
  hovered?: boolean;
  active?: boolean;
  snoozeOpen?: boolean;
  /** Fade the row so the frame's focus stands out (catalogue frames only). */
  dim?: boolean;
}

export interface SectionSpec {
  /** Workspace ids to show in order; undefined means every row in the section. */
  shown?: readonly string[];
  /** Section header count; 0 hides the section (except the always-visible Inbox). Defaults to the real count. */
  total?: number;
  /** Snoozed and Archived start collapsed; Pinned, Inbox and Running start open. */
  collapsed?: boolean;
  flags?: Readonly<Record<string, RowFlags>>;
}

export interface PanelSpec {
  pinned?: SectionSpec;
  inbox?: SectionSpec;
  working?: SectionSpec;
  snoozed?: SectionSpec;
  settled?: SectionSpec;
  /** Host filter chips above the list (when more than one host is configured). */
  hosts?: boolean;
  /** Show each row's host name under the project (All hosts mode). */
  hostLabels?: boolean;
}

const esc = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const PATHS: Record<string, string> = {
  Inbox:
    '<polyline points="22 12 16 12 14 15 10 15 8 12 2 12"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/>',
  ChevronDown: '<path d="m6 9 6 6 6-6"/>',
  ChevronsDown: '<path d="m7 6 5 5 5-5"/><path d="m7 13 5 5 5-5"/>',
  CheckCheck: '<path d="M18 6 7 17l-5-5"/><path d="m22 10-7.5 7.5L13 16"/>',
  Trash2:
    '<path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><line x1="10" y1="11" x2="10" y2="17"/><line x1="14" y1="11" x2="14" y2="17"/>',
  Check: '<path d="M20 6 9 17l-5-5"/>',
  MoreHorizontal:
    '<circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/>',
  Pin: '<path d="M12 17v5"/><path d="M9 10.6a2 2 0 0 1-1 1.7V15h8v-2.7a2 2 0 0 1-1-1.7L14 5h1V3H9v2h1z"/>',
  Folder:
    '<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>',
  Server:
    '<rect width="20" height="8" x="2" y="2" rx="2" ry="2"/><rect width="20" height="8" x="2" y="14" rx="2" ry="2"/><line x1="6" x2="6.01" y1="6" y2="6"/><line x1="6" x2="6.01" y1="18" y2="18"/>',
  Clock: '<circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>',
  AlarmClock:
    '<circle cx="12" cy="13" r="8"/><path d="M12 9v4l2 2"/><path d="M5 3 2 6"/><path d="m22 6-3-3"/><path d="M6.38 18.7 4 21"/><path d="M17.64 18.67 20 21"/>',
  AlarmClockOff:
    '<path d="M6.87 6.87a8 8 0 1 0 11.26 11.26"/><path d="M19.9 14.25a8 8 0 0 0-9.15-9.15"/><path d="m22 6-3-3"/><path d="M6.26 18.67 4 21"/><path d="m2 2 20 20"/><path d="M4 4 2 6"/><path d="m5 5 1 1"/>',
  Undo2:
    '<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5a5.5 5.5 0 0 1-5.5 5.5H11"/>',
  MessageCircleQuestion:
    '<path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><path d="M12 17h.01"/>',
  CircleAlert:
    '<circle cx="12" cy="12" r="10"/><line x1="12" x2="12" y1="8" y2="12"/><line x1="12" x2="12.01" y1="16" y2="16"/>',
  LoaderCircle: '<path d="M21 12a9 9 0 1 1-6.219-8.56"/>',
  CircleCheck: '<circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/>',
  CircleDot: '<circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="1"/>',
  CircleX: '<circle cx="12" cy="12" r="10"/><path d="m15 9-6 6"/><path d="m9 9 6 6"/>',
  GitPullRequest:
    '<circle cx="18" cy="18" r="3"/><circle cx="6" cy="6" r="3"/><path d="M13 6h3a2 2 0 0 1 2 2v7"/><line x1="6" x2="6" y1="9" y2="21"/>',
  GitPullRequestDraft:
    '<circle cx="18" cy="18" r="3"/><circle cx="6" cy="6" r="3"/><path d="M13 6h3a2 2 0 0 1 2 2v7"/><line x1="6" x2="6" y1="9" y2="21" stroke-dasharray="2 3"/>',
  GitPullRequestClosed:
    '<circle cx="6" cy="6" r="3"/><path d="M6 9v12"/><path d="m21 3-6 6"/><path d="m21 9-6-6"/><path d="M18 9v1.5"/><path d="M18 15v3"/>',
  GitMerge:
    '<circle cx="18" cy="18" r="3"/><circle cx="6" cy="6" r="3"/><path d="M6 21V9a9 9 0 0 0 9 9"/>',
  SlidersHorizontal:
    '<line x1="21" x2="14" y1="4" y2="4"/><line x1="10" x2="3" y1="4" y2="4"/><line x1="21" x2="12" y1="12" y2="12"/><line x1="8" x2="3" y1="12" y2="12"/><line x1="21" x2="16" y1="20" y2="20"/><line x1="12" x2="3" y1="20" y2="20"/><line x1="14" x2="14" y1="2" y2="6"/><line x1="8" x2="8" y1="10" y2="14"/><line x1="16" x2="16" y1="18" y2="22"/>',
};

function icon(name: string, size: number, strokeWidth = 2) {
  const body = PATHS[name];
  if (!body) return "";
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${strokeWidth}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
}

function hostChip(label: string, selected: boolean, online?: boolean) {
  const dot = online == null ? "" : `<span class="dot${online ? " online" : ""}" aria-hidden="true"></span>`;
  return `<button class="host-chip${selected ? " selected" : ""}" type="button" aria-pressed="${selected}">${dot}<span>${esc(label)}</span></button>`;
}

function actionButton(name: string, label: string, selected = false) {
  return `<button class="action-btn${selected ? " selected" : ""}" type="button" title="${esc(label)}" aria-label="${esc(label)}">${icon(name, 15)}</button>`;
}

function renderPrChip(badge: PullRequestBadge) {
  const number = badge.number != null ? `<span>${badge.number}</span>` : "";
  const check =
    badge.checks?.tone === "failure"
      ? `<span class="pr-check tone-${badge.checks.tone}">${icon(badge.checks.icon, 13)}</span>`
      : "";
  const label = `Pull request ${badge.number ?? ""}`.trim();
  return `<span class="pr-chip tone-${badge.tone}" role="link" title="${esc(label)}" aria-label="${esc(label)}">${icon(badge.icon, 13)}${number}${check}</span>`;
}

function renderSnoozeChips(now: number) {
  const chips: string[] = [];
  for (const preset of resolveSnoozePresets(now)) {
    chips.push(
      `<button class="chip" type="button" aria-label="Snooze: ${esc(preset.label)}"><span>${esc(preset.label)}</span><span class="when">${esc(preset.when)}</span></button>`,
    );
  }
  chips.push(
    `<button class="chip wide" type="button" aria-label="Snooze: Custom">${icon("SlidersHorizontal", 13)}<span>Custom</span></button>`,
  );
  return `<div class="snooze-chips">${chips.join("")}</div>`;
}

function renderRow(
  fx: Fixture,
  section: Section,
  row: SectionRow,
  flags: RowFlags,
  hostLabel: string | null,
  now: number,
) {
  const { ws, entry } = row;
  const status = rowStatus(ws, entry, section, now);
  const showActions = !!flags.hovered || !!flags.snoozeOpen;
  const faded = recedes(ws, entry, section);
  const title = ws.title?.trim() || ws.name || "Untitled";
  const badge = fx.badges[ws.id];

  let slot = "";
  if (showActions) {
    const buttons: string[] = [];
    if (section === "snoozed") {
      buttons.push(actionButton("AlarmClockOff", "Wake now"));
    } else if (section !== "settled") {
      buttons.push(actionButton("Clock", "Snooze", !!flags.snoozeOpen));
    }
    if (section === "settled") {
      buttons.push(actionButton("Undo2", "Move to inbox"));
    } else {
      buttons.push(actionButton("Check", "Done (archive)"));
    }
    slot = `<div class="row-actions">${buttons.join("")}</div>`;
  } else if (status) {
    const spin = status.spin ? " spin" : "";
    slot = `<span class="status tone-${status.tone}"><span class="status-ic${spin}">${icon(status.icon, 13)}</span><span>${esc(status.text)}</span></span>`;
  } else if (section === "snoozed" && entry?.snoozedUntil != null) {
    slot = `<span class="status tone-muted"><span class="status-ic">${icon("AlarmClock", 13)}</span><span>${esc(snoozeWakeLabel(entry.snoozedUntil, now))}</span></span>`;
  } else {
    slot = `<span class="time">${esc(relativeTime(activityTime(ws, entry), now))}</span>`;
  }

  const pin = section === "pinned" ? `<span class="row-pin" title="Unpin" aria-label="Unpin">${icon("Pin", 12)}</span>` : "";
  const project = ws.projectDisplayName || ws.name;
  const hasHost = hostLabel != null;
  const hostHtml = hasHost
    ? `<div class="meta-line host">${icon("Server", 12)}<span class="name">${esc(hostLabel)}</span></div>`
    : "";
  const prHtml = badge ? renderPrChip(badge) : "";
  const chips = flags.snoozeOpen ? renderSnoozeChips(now) : "";
  const rowClasses = ["row"];
  if (faded) rowClasses.push("recede");
  if (section === "working") rowClasses.push("working");
  if (flags.dim) rowClasses.push("dim");
  const mainClasses = ["row-main"];
  if (flags.active) mainClasses.push("active");
  if (flags.hovered) mainClasses.push("hovered");

  return `<div class="${rowClasses.join(" ")}">
      <div class="${mainClasses.join(" ")}">
        <div class="row-top">
          <span class="row-title">${esc(title)}</span>
          <div class="row-top-meta">${pin}<div class="row-slot">${slot}</div></div>
        </div>
        <div class="row-bottom${hasHost ? " has-host" : ""}">
          <div class="row-meta">
            <div class="meta-line project">${icon("Folder", 12)}<span class="name">${esc(project)}</span></div>
            ${hostHtml}
          </div>
          ${prHtml}
        </div>
        <button class="row-menu" type="button" title="More actions for ${esc(title)}" aria-label="More actions for ${esc(title)}">${icon("MoreHorizontal", 15)}</button>
      </div>
      ${chips}
    </div>`;
}

export function renderPanel(fx: Fixture, spec: PanelSpec, now = NOW) {
  const ordered = orderedSections(fx, now);
  const chunks: string[] = [];

  if (spec.hosts && fx.hosts.length > 1) {
    const chips = [hostChip("All hosts", true)];
    for (const host of fx.hosts) chips.push(hostChip(host.label, false, host.status === "online"));
    chunks.push(`<div class="host-chips">${chips.join("")}</div>`);
  }

  let shelfStarted = false;
  for (const section of SECTION_ORDER) {
    const orderedRows = ordered[section];
    const secSpec: SectionSpec = spec[section] ?? {};
    const total = secSpec.total ?? orderedRows.length;
    if (total === 0 && section !== "inbox") continue;

    const collapsed = secSpec.collapsed ?? (section === "snoozed" || section === "settled");
    const rows: SectionRow[] = [];
    if (secSpec.shown) {
      for (const id of secSpec.shown) {
        const row = orderedRows.find((r) => r.ws.id === id);
        if (row) rows.push(row);
      }
    } else {
      for (const row of orderedRows) rows.push(row);
    }

    const isShelf = SHELVES.includes(section);
    let shelfStart = false;
    if (isShelf && !shelfStarted && total > 0) {
      shelfStart = true;
      shelfStarted = true;
    }

    let trailing = "";
    if (section === "inbox" && total > 0) {
      trailing = `<button class="icon-btn" type="button" title="Mark all done (archive)" aria-label="Mark all done (archive)">${icon("CheckCheck", 16)}</button>`;
    } else if (section === "settled" && total > 0) {
      const label = `Archive all ${total} in Paseo`;
      trailing = `<button class="icon-btn" type="button" title="${esc(label)}" aria-label="${esc(label)}">${icon("Trash2", 16)}</button>`;
    }

    const title = SECTION_TITLE[section];
    const header = `<div class="section-head">
        <button class="section-toggle" type="button" aria-label="${collapsed ? "Expand" : "Collapse"} ${title}">
          <span class="chevron">${icon("ChevronDown", 14)}</span>
          <span class="section-title">${title}</span>
          <span class="section-count">${total}</span>
        </button>
        ${trailing}
      </div>`;

    let body = "";
    if (!collapsed) {
      const items: string[] = [];
      if (section === "inbox" && total === 0) {
        items.push(`<div class="empty-inbox"><span class="empty-ic">${icon("CircleCheck", 16)}</span><span>Inbox zero</span></div>`);
      }
      const flagsById = secSpec.flags ?? {};
      for (const row of rows) {
        const flags = flagsById[row.ws.id] ?? {};
        const hostLabel = spec.hostLabels
          ? (fx.hosts.find((h) => h.serverId === row.ws.hostId)?.label ?? row.ws.hostId)
          : null;
        items.push(renderRow(fx, section, row, flags, hostLabel, now));
      }
      if (section === "settled" && total > rows.length) {
        const label = `Show more (${total - rows.length} left)`;
        items.push(
          `<div class="show-more"><button class="icon-btn" type="button" title="${esc(label)}" aria-label="${esc(label)}">${icon("ChevronsDown", 16)}</button></div>`,
        );
      }
      body = `<div class="section-body">${items.join("\n")}</div>`;
    }

    const classes = ["section"];
    if (shelfStart) classes.push("shelf-start");
    if (collapsed) classes.push("collapsed");
    chunks.push(
      `<section class="${classes.join(" ")}">${header}${body}</section>`,
    );
  }

  return `<aside class="sidebar" role="img" aria-label="Inbox Panel sidebar with pinned, inbox, running, snoozed and archived agents">
    <div class="sidebar-scroll">
      ${chunks.join("\n")}
    </div>
  </aside>`;
}

const PANEL_CSS = `
  :root {
    color-scheme: dark;
    --panel: #111114;
    --border: #2a2a30;
    --fg: #f2f2f3;
    --muted: #9c9ca3;
    --hover: rgba(255, 255, 255, .06);
    --active: rgba(255, 255, 255, .10);
    --accent: #7aa2f7;
    --green: #3fb68b;
    --purple: #a371f7;
    --amber: #e3a008;
    --red: #f85149;
    --blue: #38bdf8;
  }
  * { box-sizing: border-box; }
  .sidebar {
    width: 420px; max-width: 100%; min-height: 760px;
    background: var(--panel); border: 1px solid var(--border); border-radius: 16px;
    color: var(--fg); display: flex; flex-direction: column; overflow: hidden;
    font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
    -webkit-font-smoothing: antialiased;
  }
  .sidebar-scroll { flex: 1; display: flex; flex-direction: column; padding-top: 4px; padding-bottom: 12px; }
  .host-chips { display: flex; flex-wrap: wrap; gap: 6px; padding: 2px 12px 4px; }
  .host-chip {
    display: flex; align-items: center; gap: 6px; height: 26px; padding: 0 10px;
    border-radius: 999px; border: 1px solid var(--border); background: transparent;
    color: var(--muted); font-family: inherit; font-size: 12px; line-height: 1;
  }
  .host-chip.selected { background: var(--active); color: var(--fg); font-weight: 600; }
  .host-chip .dot { width: 6px; height: 6px; border-radius: 3px; background: var(--muted); opacity: .5; }
  .host-chip .dot.online { background: var(--green); opacity: 1; }
  .section { margin-top: 8px; }
  .section.shelf-start { margin-top: auto; padding-top: 8px; }
  .section-head { display: flex; align-items: center; margin: 0 6px; padding-right: 4px; min-height: 28px; }
  .section-toggle {
    flex: 1; display: flex; align-items: center; gap: 6px; padding: 5px 4px;
    background: transparent; border: 0; border-radius: 6px; color: var(--muted);
    font-family: inherit; cursor: pointer; text-align: left;
  }
  .section-title { font-size: 13px; font-weight: 600; line-height: 18px; }
  .section-count { font-size: 13px; line-height: 18px; }
  .chevron { display: grid; place-items: center; transition: transform .16s; }
  .section.collapsed .chevron { transform: rotate(-90deg); }
  .icon-btn {
    width: 28px; height: 28px; border-radius: 6px; display: grid; place-items: center;
    color: var(--muted); background: transparent; border: 0; padding: 0; cursor: pointer;
  }
  .section-body {}
  .row { margin: 0 6px; }
  .row-main { position: relative; min-height: 58px; border-radius: 8px; padding: 2px 0 6px; }
  .row-main.active { background: var(--active); }
  .row-main.hovered:not(.active) { background: var(--hover); }
  .row-top { display: flex; align-items: center; height: 28px; padding: 2px 6.5px 0 10px; }
  .row-top-meta { display: flex; align-items: center; height: 28px; flex: 0 0 auto; }
  .row-pin { width: 20px; height: 20px; display: grid; place-items: center; color: var(--accent); flex: 0 0 auto; }
  .row-title {
    flex: 1; min-width: 0; font-size: 14px; line-height: 20px; font-weight: 500;
    color: var(--fg); white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  }
  .row.recede .row-title { opacity: .75; font-weight: 400; }
  .row.working .row-title { opacity: .7; }
  .row-slot { display: flex; align-items: center; height: 28px; flex: 0 0 auto; }
  .status { display: flex; align-items: center; gap: 4px; padding: 0 4px; font-size: 12px; font-weight: 500; line-height: 18px; }
  .status-ic { display: grid; place-items: center; flex: 0 0 auto; }
  .status-ic.spin { animation: spin 1.1s linear infinite; }
  .status.tone-muted { color: var(--muted); }
  .time { padding: 0 4px; font-size: 12px; line-height: 18px; color: var(--muted); }
  .row-actions { display: flex; align-items: center; gap: 2px; }
  .action-btn {
    width: 24px; height: 24px; border-radius: 6px; display: grid; place-items: center;
    color: var(--muted); background: transparent; border: 0; padding: 0; cursor: pointer;
  }
  .action-btn.selected { background: var(--active); color: var(--fg); }
  .row-bottom { display: flex; align-items: center; padding-left: 10px; padding-right: 34px; }
  .row-bottom.has-host { align-items: flex-start; }
  .row-meta { flex: 1; min-width: 0; }
  .meta-line { display: flex; align-items: center; gap: 4px; color: var(--muted); font-size: 12px; line-height: 18px; }
  .meta-line svg { flex: 0 0 auto; }
  .meta-line .name { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .meta-line.host { opacity: .7; margin-top: 1px; }
  .row.working .meta-line.project { opacity: .7; }
  .row-menu {
    position: absolute; right: 4px; top: 28px; width: 28px; height: 28px;
    border-radius: 6px; display: grid; place-items: center; color: var(--muted);
    background: transparent; border: 0; padding: 0; cursor: pointer;
  }
  .row-main.hovered .row-menu, .row-main.menu-open .row-menu { color: var(--fg); }
  .pr-chip { display: flex; align-items: center; gap: 4px; flex: 0 0 auto; padding: 2px 4px 2px 8px; font-size: 12px; line-height: 16px; }
  .pr-chip .pr-check { display: inline-flex; align-items: center; flex: 0 0 auto; }
  .tone-success { color: var(--green); }
  .tone-pending { color: var(--amber); }
  .tone-failure { color: var(--red); }
  .tone-merged { color: var(--purple); }
  .tone-muted { color: var(--muted); }
  .tone-approval { color: var(--amber); }
  .tone-working { color: var(--blue); }
  .tone-failed { color: var(--red); }
  .tone-done { color: var(--green); }
  .tone-woke { color: var(--accent); }
  .snooze-chips { display: flex; flex-wrap: wrap; gap: 6px; padding: 2px 8px 8px; }
  .chip {
    flex: 1 1 40%; height: 30px; display: flex; align-items: center; justify-content: space-between;
    gap: 6px; padding: 0 10px; border-radius: 8px; border: 1px solid var(--border);
    background: transparent; color: var(--muted); font-family: inherit; font-size: 12px;
    white-space: nowrap; overflow: hidden; cursor: pointer;
  }
  .chip.wide { flex-basis: 100%; justify-content: center; }
  .chip .when { opacity: .8; }
  .chip svg { flex: 0 0 auto; }
  .show-more { display: flex; align-items: center; justify-content: center; padding: 2px 0; }
  .empty-inbox { display: flex; align-items: center; gap: 8px; padding: 10px 32px; color: var(--muted); font-size: 12px; }
  .empty-inbox .empty-ic { display: grid; place-items: center; color: var(--green); }
  @keyframes spin { to { transform: rotate(360deg); } }
`;

export function renderDemoPage(fx: Fixture = fixture, now = NOW) {
  const spec: PanelSpec = {
    inbox: { flags: { "rate-limit": { hovered: true, active: true } } },
  };
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Inbox Panel — demo UI</title>
<style>
  html, body { margin: 0; }
  body {
    width: 1080px; height: 1080px;
    background: #080809; color: var(--fg);
    display: grid; place-items: center;
  }
${PANEL_CSS}
</style>
</head>
<body>
  ${renderPanel(fx, spec, now)}
</body>
</html>
`;
}

const FRAME_CSS = `
  body { margin: 0; width: 1600px; font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif; -webkit-font-smoothing: antialiased; }
  .frame {
    width: 1600px; height: 1200px; position: relative; overflow: hidden;
    background-color: #0a0b0d;
    background-image:
      radial-gradient(circle, rgba(255, 255, 255, .05) 1px, transparent 1.4px),
      radial-gradient(1050px 820px at 76% 50%, #22262f 0%, #14161a 52%, #0a0b0d 100%);
    background-size: 26px 26px, auto;
    color: #f5f6f8;
  }
  .frame .copy { position: absolute; left: 96px; top: 50%; transform: translateY(-50%); width: 620px; }
  .eyebrow { display: flex; align-items: center; gap: 12px; font-size: 20px; }
  .eyebrow .tile-ic { width: 42px; height: 42px; border-radius: 12px; background: #22262f; border: 1px solid #333845; display: grid; place-items: center; color: #fff; flex: 0 0 auto; }
  .eyebrow strong { font-weight: 700; color: #ffffff; }
  .frame h2 { font-size: 60px; font-weight: 700; letter-spacing: -.025em; line-height: 1.12; margin: 24px 0 0; text-wrap: balance; color: #f7f8fa; }
  .frame .lede { margin: 20px 0 0; font-size: 22px; line-height: 1.5; color: #9aa1ad; max-width: 560px; text-wrap: pretty; }
  .frame .shot { position: absolute; right: 72px; top: 50%; transform: translateY(-50%) scale(var(--shot-scale, 1.02)); transform-origin: center right; }
  .frame .sidebar { min-height: 0; }
  .frame .row.dim { opacity: .35; }
  .frame .sidebar { border-radius: 18px; box-shadow: 0 40px 90px rgba(0, 0, 0, .55), 0 8px 24px rgba(0, 0, 0, .45); }
`;

export function renderCataloguePage(fx: Fixture = fixture, now = NOW) {
  const ordered = orderedSections(fx, now);
  const hidden: SectionSpec = { shown: [], total: 0 };
  const archived = ordered.settled.map((r) => r.ws.id);
  const archivedFirst = archived[0];

  const frames: { id: string; headline: string; sub: string; scale: number; spec: PanelSpec }[] = [
    {
      id: "overview",
      headline: "Your agents, sorted like email",
      sub: "What needs you stays in the inbox. Archive it when you're done, snooze or pin the rest.",
      scale: 1.7,
      spec: {},
    },
    {
      id: "hosts",
      headline: "Every host, one inbox",
      sub: "Filter by host or show them all. Status stays in sync across every connected client.",
      scale: 1.7,
      spec: {
        hosts: true,
        hostLabels: true,
        pinned: hidden,
        inbox: {
          shown: ["rate-limit", "orders-migration", "login-test", "getting-started"],
          total: 4,
        },
      },
    },
    {
      id: "snooze",
      headline: "Snooze it. Wake to it later",
      sub: "One hour, three hours, tomorrow morning, next Monday, or any custom number of hours or days.",
      scale: 1.7,
      spec: {
        pinned: hidden,
        working: hidden,
        inbox: {
          flags: {
            "rate-limit": { dim: true },
            "orders-migration": { hovered: true, snoozeOpen: true },
            "login-test": { dim: true },
            "getting-started": { dim: true },
            "rate-limit-docs": { dim: true },
          },
        },
        snoozed: { collapsed: false },
      },
    },
    {
      id: "archive",
      headline: "Done? Archive\u00a0it. Pin the rest",
      sub: "Archived agents return when they start running again or need you. Undo any row back to the inbox.",
      scale: 1.7,
      spec: {
        inbox: { shown: [], total: 0 },
        working: hidden,
        snoozed: hidden,
        settled: {
          collapsed: false,
          shown: archived.slice(0, 6),
          total: archived.length,
          flags: archivedFirst ? { [archivedFirst]: { hovered: true } } : {},
        },
      },
    },
  ];

  const eyebrow = `<p class="eyebrow"><span class="tile-ic">${icon("Inbox", 24)}</span><strong>Inbox Panel</strong></p>`;

  const rendered = frames.map(
    (frame) => `  <!-- Frame: ${frame.id} -->
  <section class="frame" id="${frame.id}">
    <div class="copy">
      ${eyebrow}
      <h2>${esc(frame.headline)}</h2>
      <p class="lede">${esc(frame.sub)}</p>
    </div>
    <div class="shot" style="--shot-scale: ${frame.scale}">
      ${renderPanel(fx, frame.spec, now)}
    </div>
  </section>`,
  );

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Inbox Panel — catalogue frames</title>
<style>
${PANEL_CSS}
${FRAME_CSS}
</style>
</head>
<body>
${rendered.join("\n\n")}
</body>
</html>
`;
}

async function main() {
  const dir = path.dirname(fileURLToPath(import.meta.url));
  await writeFile(path.join(dir, "inbox-panel-demo.html"), renderDemoPage());
  await writeFile(path.join(dir, "catalogue.html"), renderCataloguePage());
}

if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) {
  void main();
}
