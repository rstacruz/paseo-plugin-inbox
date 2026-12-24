// Inbox Panel sidebar view: replaces Paseo's default sidebar list and groups workspaces into Pinned, Inbox, Running, Snoozed and Settled.
// State comes from the plugin server (subscription push); this view only reads it and sends actions. Rename and archive write to Paseo itself (workspace title and archive).
// Layout, statuses, row menu and snooze presets follow t3code. Differences: an unread agent is marked read after being open for a while (it stays in the inbox until settled), and buttons are icon-only.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Animated, Easing, Platform, Pressable, Text, TextInput, View, type LayoutChangeEvent } from "react-native";
import type { PluginSidebarViewProps, WorkspaceRef } from "@getpaseo/plugin/client";
import { copyText as copyToClipboard, Icon, ScrollView, useToast } from "@getpaseo/plugin/client/ui";
import { openExternalUrl, useHosts, usePaseo, useRpc, useSettings, useSubscription, useWorkspace, useWorkspaces } from "@getpaseo/plugin/client";
import type { PluginTheme } from "@getpaseo/plugin";
import { actionRpc, prefsSettings, stateSubscription, type InboxOp, type InboxStateMap } from "../shared/contract";
import {
  SECTION_ORDER,
  type Section,
  type StatusTone,
  type SnoozeUnit,
  activityTime,
  customSnoozeUntil,
  applyOp,
  isSettling,
  isListed,
  isUnread,
  recedes,
  relativeTime,
  resolveSnoozePresets,
  rowStatus,
  sectionOf,
  snoozeWakeLabel,
  pullRequestBadge,
  sortKey,
  type BadgeTone,
  type PullRequestBadge,
} from "../shared/inbox";
import { tween, useMountAnim, useToggleAnim, webTransition } from "./anim";

const SECTION_TITLE: Record<Section, string> = {
  pinned: "Pinned",
  inbox: "Inbox",
  working: "Running",
  snoozed: "Snoozed",
  settled: "Settled",
};
// Like t3code: Settled shows 10 at first, and "Show more" adds 25 at a time.
const SETTLED_INITIAL = 10;
const SETTLED_PAGE = 25;
/** An unread agent you have open is marked read after this long. */
const READ_AFTER_MS = 5000;
const SHELVES: readonly Section[] = ["working", "snoozed", "settled"];
const FONT = { title: 14, meta: 12, section: 13, chip: 12 };
/** Fixed height for the first line (title and status). */
const LINE1_H = 28;
/** GitHub's merged-PR purple (not the theme accent, which reads as gold in some themes). */
const PR_MERGED = "#a371f7";
const CHIP_H = 30;
/** Sideboard-style row menu: a three-dot button in the bottom-right corner, below the status/timestamp. */
const ROW_MENU_SIZE = 28;
const ROW_MENU_ICON_SIZE = 15;
const ROW_MENU_RIGHT = 4;
const ROW_MENU_BOTTOM = 2;
/** Title-line meta right inset, so the pin/status line up over the menu icon. */
const META_RIGHT_INSET = (ROW_MENU_SIZE - ROW_MENU_ICON_SIZE) / 2;
/** Right inset on the second line so the PR chip sits close to the menu button. */
const ROW_BOTTOM_RIGHT_INSET = ROW_MENU_RIGHT + ROW_MENU_SIZE - 1;
/** Menu button top: stacked just under the title line, like Sideboard's row menu. */
const ROW_MENU_TOP = LINE1_H - 2;
/** Minimum row height so the menu button fits below the title line. */
const MIN_ROW_H = ROW_MENU_TOP + ROW_MENU_SIZE + ROW_MENU_BOTTOM;

// Declare only the DOM features in use (plugins have no DOM type library; `document` exists only on web).
declare const document: unknown;
interface DomEvent {
  preventDefault(): void;
  clientX: number;
  clientY: number;
  key?: string;
}
interface DomRect {
  left: number;
  top: number;
  bottom: number;
}
interface DomNode {
  addEventListener(type: string, fn: (ev: DomEvent) => void): void;
  removeEventListener(type: string, fn: (ev: DomEvent) => void): void;
  setAttribute(name: string, value: string): void;
  getBoundingClientRect(): DomRect;
  /** Only on the document. */
  visibilityState?: string;
}
function asDom(node: unknown): DomNode | null {
  const n = node as Partial<DomNode> | null;
  return n && typeof n.addEventListener === "function" ? (n as DomNode) : null;
}

/** DOM mouseenter/mouseleave: moving onto a child (a row button) does not count as leaving. */
function useHover(): [React.RefObject<View | null>, boolean] {
  const ref = useRef<View | null>(null);
  const [hovered, setHovered] = useState(false);
  useEffect(() => {
    if (Platform.OS !== "web") return;
    const el = asDom(ref.current);
    if (!el) return;
    const enter = () => setHovered(true);
    const leave = () => setHovered(false);
    el.addEventListener("mouseenter", enter);
    el.addEventListener("mouseleave", leave);
    return () => {
      el.removeEventListener("mouseenter", enter);
      el.removeEventListener("mouseleave", leave);
    };
  }, []);
  return [ref, hovered];
}

/** Web right-click: replaces the browser's own menu with a handler given the click position. No-op where there is no DOM (mobile uses long-press). */
function useContextMenu(ref: React.RefObject<View | null>, onOpen: (clientX: number, clientY: number) => void) {
  const latest = useRef(onOpen);
  latest.current = onOpen;
  useEffect(() => {
    if (Platform.OS !== "web") return;
    const el = asDom(ref.current);
    if (!el) return;
    const fn = (ev: DomEvent) => {
      ev.preventDefault();
      latest.current(ev.clientX, ev.clientY);
    };
    el.addEventListener("contextmenu", fn);
    return () => el.removeEventListener("contextmenu", fn);
  }, [ref]);
}

/**
 * The workspace's pull request as Paseo's daemon reports it. The plugin's workspace snapshot has no PR, so this reads Paseo's own workspace record:
 * fetched once when the row mounts, then kept current by the daemon's workspace updates.
 */
function usePullRequest(wsRef: WorkspaceRef) {
  const paseo = usePaseo();
  // Cached workspaces stay listed while a host reconnects, but its API only resolves while online.
  const online = useHosts().some((h) => h.serverId === wsRef.hostId && h.status === "online");
  const [badge, setBadge] = useState<PullRequestBadge | null>(null);
  useEffect(() => {
    if (!online) return;
    let alive = true;
    let unsubscribe: (() => void) | undefined;
    try {
      const handle = paseo.workspaces.ref(wsRef);
      const read = () => {
        if (!alive) return;
        const next = pullRequestBadge(handle.current()?.githubRuntime?.pullRequest);
        setBadge((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
      };
      // A handle made from an id has no record until it is fetched.
      void handle.refresh().then(read, () => {});
      unsubscribe = handle.subscribe(read);
    } catch {
      // The host disconnected between this row rendering and the effect running.
    }
    return () => {
      alive = false;
      unsubscribe?.();
    };
  }, [paseo, wsRef.key, wsRef.hostId, online]);
  return badge;
}

function useNow(intervalMs: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);
  return now;
}

/** A light foreground means a dark theme. Hover and selection use translucent overlays so they match the host sidebar background. */
function overlays(theme: PluginTheme) {
  const fg = theme.colors.foreground;
  let light = 0.9;
  const hex = /^#([0-9a-f]{6})/i.exec(fg);
  const rgb = /rgba?\((\d+)[ ,]+(\d+)[ ,]+(\d+)/i.exec(fg);
  if (hex) {
    const v = parseInt(hex[1]!, 16);
    light = (((v >> 16) & 255) + ((v >> 8) & 255) + (v & 255)) / 765;
  } else if (rgb) {
    light = (Number(rgb[1]) + Number(rgb[2]) + Number(rgb[3])) / 765;
  }
  const dark = light > 0.5;
  return {
    hover: dark ? "rgba(255,255,255,0.06)" : "rgba(0,0,0,0.05)",
    active: dark ? "rgba(255,255,255,0.10)" : "rgba(0,0,0,0.08)",
  };
}

/** Status colors follow t3code: needs you amber, running sky blue, failed red, finished green, woke uses the accent. */
function toneColor(theme: PluginTheme, tone: StatusTone): string {
  const c = theme.colors;
  if (tone === "approval") return c.statusWarning;
  if (tone === "working") return "#38bdf8";
  if (tone === "failed") return c.statusDanger;
  if (tone === "finished") return c.statusSuccess;
  return c.accent;
}

type Act = (ids: string[], op: InboxOp, until?: number) => void;
type Colors = { hover: string; active: string };

export function InboxSidebar(props: PluginSidebarViewProps) {
  const { theme } = props;
  const now = useNow(20_000);
  const [state, setState] = useState<InboxStateMap>({});
  useSubscription(stateSubscription, {}, (ev) => setState(ev.state));
  const call = useRpc(actionRpc);
  const act = useCallback<Act>(
    (ids, op, until) => {
      if (!ids.length) return;
      // Purge is a Paseo archive; the archive hook pushes the resulting state back instead.
      if (op !== "purge") {
        const t = Date.now();
        setState((prev) => {
          const next = { ...prev };
          for (const id of ids) next[id] = applyOp(prev[id] ?? {}, op, t, until);
          return next;
        });
      }
      void call({ workspaceIds: ids, op, until }).catch(() => {});
    },
    [call],
  );

  // Viewing an unread agent for READ_AFTER_MS marks it read (it stays in the inbox). On web the clock only runs while the window is visible.
  const activeId = props.active.workspace?.id ?? null;
  const activeUnread = activeId != null && isUnread(state[activeId]);
  useEffect(() => {
    if (!activeId || !activeUnread) return;
    const doc = asDom(typeof document === "undefined" ? null : document);
    // Each arm() supersedes earlier timers.
    let generation = 0;
    const arm = () => {
      const mine = ++generation;
      if (doc?.visibilityState === "hidden") return;
      setTimeout(() => {
        if (mine === generation) act([activeId], "read");
      }, READ_AFTER_MS);
    };
    arm();
    doc?.addEventListener("visibilitychange", arm);
    return () => {
      generation++;
      doc?.removeEventListener("visibilitychange", arm);
    };
  }, [activeId, activeUnread, act]);

  // Host filter (like the default sidebar's Display sheet): chips above the list when more than one host is configured, persisted per device.
  const hosts = useHosts();
  const prefs = useSettings(prefsSettings);
  const [hostId, setHostId] = useState<string | null>(null);
  const pickedHost = useRef(false);
  const adoptedPrefs = useRef(false);
  useEffect(() => {
    if (adoptedPrefs.current || prefs.status !== "ready") return;
    adoptedPrefs.current = true;
    if (!pickedHost.current) setHostId(prefs.values.hostId);
  }, [prefs]);
  const pickHost = (id: string | null) => {
    pickedHost.current = true;
    setHostId(id);
    if (prefs.status === "ready") void prefs.save({ hostId: id }, prefs.revision);
  };
  // A saved host that no longer exists (removed host) falls back to all hosts.
  const activeHost = hostId != null && (hosts.length === 0 || hosts.some((h) => h.serverId === hostId)) ? hostId : null;

  const groups = useWorkspaces({
    hosts: activeHost ? [activeHost] : undefined,
    where: isListed,
    groupBy: (ws) => sectionOf(ws, state[ws.id], undefined, now),
    orderBy: (a, b) => {
      const ea = state[a.id];
      const eb = state[b.id];
      return sortKey(b, eb, sectionOf(b, eb, undefined, now)) - sortKey(a, ea, sectionOf(a, ea, undefined, now));
    },
  });
  const bySection = useMemo(() => {
    const m = new Map<string, readonly WorkspaceRef[]>();
    for (const g of groups) m.set(g.key, g.items);
    return m;
  }, [groups]);

  const colors = useMemo(() => overlays(theme), [theme]);
  // Right-click menu: a floating layer over the list, positioned where the click happened.
  const rootRef = useRef<View | null>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [menu, setMenu] = useState<MenuState | null>(null);
  const openMenu = useCallback((clientX: number, clientY: number, content: MenuContent, rowId?: string) => {
    if (Platform.OS === "web") {
      const rect = asDom(rootRef.current)?.getBoundingClientRect();
      setMenu({ x: clientX - (rect?.left ?? 0), y: clientY - (rect?.top ?? 0), ...content, rowId });
      return;
    }
    rootRef.current?.measure?.((_x, _y, _width, _height, pageX, pageY) => {
      setMenu({ x: clientX - pageX, y: clientY - pageY, ...content, rowId });
    });
  }, []);
  // Running, Snoozed and Settled are drawers pinned to the bottom of the sidebar; Running starts expanded, the other two collapsed.
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({ working: false, snoozed: true, settled: true });
  const firstShelf = SHELVES.find((sec) => (bySection.get(sec)?.length ?? 0) > 0);
  const [settledShown, setSettledShown] = useState(SETTLED_INITIAL);
  const sectionTrailing = (section: Section, refs: readonly WorkspaceRef[]): React.ReactNode => {
    if (section !== "settled" || refs.length === 0) return null;
    return <PurgeButton theme={theme} colors={colors} count={refs.length} onPurge={() => act(refs.map((r) => r.id), "purge")} />;
  };

  const hostLabel = hosts.find((h) => h.serverId === activeHost)?.label;
  // In All hosts mode each row shows which host it belongs to.
  const showHost = hosts.length > 1 && activeHost == null;
  const hostLabels = useMemo(() => new Map(hosts.map((h) => [h.serverId, h.label])), [hosts]);
  const visibleTotal = [...bySection.values()].reduce((n, refs) => n + refs.length, 0);

  return (
    <View ref={rootRef} style={{ flex: 1 }} onLayout={(ev) => setSize(ev.nativeEvent.layout)}>
    <ScrollView style={{ flex: 1 }} contentContainerStyle={{ flexGrow: 1, paddingTop: 4, paddingBottom: 12 }}>
      {hosts.length > 1 ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, paddingHorizontal: 12, paddingTop: 2, paddingBottom: 4 }}>
          <HostChip theme={theme} colors={colors} label="All hosts" selected={activeHost == null} onPress={() => pickHost(null)} />
          {hosts.map((h) => (
            <HostChip key={h.serverId} theme={theme} colors={colors} label={h.label} online={h.status === "online"} selected={activeHost === h.serverId} onPress={() => pickHost(h.serverId)} />
          ))}
        </View>
      ) : null}
      {activeHost != null && visibleTotal === 0 ? (
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: FONT.meta, paddingHorizontal: 12, paddingVertical: 4 }}>No agents on {hostLabel ?? "this host"}</Text>
      ) : null}
      {SECTION_ORDER.map((section) => {
        const refs = bySection.get(section) ?? [];
        if (refs.length === 0 && section !== "inbox") return null;
        const isCollapsed = collapsed[section] ?? false;
        const shown = section === "settled" ? refs.slice(0, settledShown) : refs;
        return (
          <View key={section} style={section === firstShelf ? { marginTop: "auto", paddingTop: 8 } : { marginTop: 8 }}>
            <SectionHeader
              theme={theme}
              colors={colors}
              title={SECTION_TITLE[section]}
              count={refs.length}
              collapsed={isCollapsed}
              onToggle={() => setCollapsed((c) => ({ ...c, [section]: !isCollapsed }))}
              trailing={sectionTrailing(section, refs)}
            />
            {!isCollapsed ? (
              <SectionBody>
                {section === "inbox" && refs.length === 0 ? <EmptyInbox theme={theme} /> : null}
                {shown.map((ref) => (
                  <Row
                    key={ref.key}
                    wsRef={ref}
                    section={section}
                    state={state}
                    act={act}
                    props={props}
                    now={now}
                    colors={colors}
                    hostLabel={showHost ? (hostLabels.get(ref.hostId) ?? ref.hostId) : null}
                    openMenu={openMenu}
                    menuOpen={menu?.rowId === ref.id}
                  />
                ))}
                {refs.length > shown.length ? (
                  <View style={{ alignItems: "center", paddingVertical: 2 }}>
                    <IconButton
                      theme={theme}
                      hoverBg={colors.hover}
                      icon="ChevronsDown"
                      label={`Show more (${refs.length - shown.length} left)`}
                      onPress={() => setSettledShown((n) => n + SETTLED_PAGE)}
                    />
                  </View>
                ) : null}
              </SectionBody>
            ) : null}
          </View>
        );
      })}
    </ScrollView>
    {menu ? <MenuLayer theme={theme} colors={colors} menu={menu} size={size} onClose={() => setMenu(null)} /> : null}
    </View>
  );
}

/** Host filter chip: selected is filled with the active overlay; the dot is green only while the host is online. */
function HostChip({
  theme,
  colors,
  label,
  online,
  selected,
  onPress,
}: {
  theme: PluginTheme;
  colors: Colors;
  label: string;
  online?: boolean;
  selected: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Host: ${label}`}
      accessibilityState={{ selected }}
      onPress={onPress}
      style={[
        {
          flexDirection: "row",
          alignItems: "center",
          gap: 6,
          height: 26,
          paddingHorizontal: 10,
          borderRadius: 999,
          borderWidth: 1,
          borderColor: theme.colors.border,
          backgroundColor: selected ? colors.active : "transparent",
        },
        webTransition,
      ]}
    >
      {online != null ? (
        <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: online ? theme.colors.statusSuccess : theme.colors.foregroundMuted, opacity: online ? 1 : 0.5 }} />
      ) : null}
      <Text numberOfLines={1} style={{ color: selected ? theme.colors.foreground : theme.colors.foregroundMuted, fontSize: FONT.chip, fontWeight: selected ? "600" : "400" }}>
        {label}
      </Text>
    </Pressable>
  );
}

function SectionHeader({
  theme,
  colors,
  title,
  count,
  collapsed,
  onToggle,
  trailing,
}: {
  theme: PluginTheme;
  colors: Colors;
  title: string;
  count: number;
  collapsed: boolean;
  onToggle: () => void;
  trailing: React.ReactNode;
}) {
  const open = useToggleAnim(!collapsed);
  const rotate = open.interpolate({ inputRange: [0, 1], outputRange: ["-90deg", "0deg"] });
  const [ref, hover] = useHover();
  return (
    <View ref={ref} style={{ flexDirection: "row", alignItems: "center", marginHorizontal: 6, paddingRight: 4 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${collapsed ? "Expand" : "Collapse"} ${title}`}
        onPress={onToggle}
        style={[
          { flex: 1, flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 4, paddingVertical: 5, borderRadius: 6 },
          { backgroundColor: hover ? colors.hover : "transparent" },
          webTransition,
        ]}
      >
        <Animated.View style={{ transform: [{ rotate }] }}>
          <Icon name="ChevronDown" size={14} color={theme.colors.foregroundMuted} />
        </Animated.View>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: FONT.section, fontWeight: "600" }}>{title}</Text>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: FONT.section }}>{count}</Text>
      </Pressable>
      {trailing}
    </View>
  );
}

/** Two-step confirmation so a bulk Paseo archive can't be triggered by one stray click. */
function PurgeButton({
  theme,
  colors,
  count,
  onPurge,
}: {
  theme: PluginTheme;
  colors: Colors;
  count: number;
  onPurge: () => void;
}) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const t = setTimeout(() => setArmed(false), 4000);
    return () => clearTimeout(t);
  }, [armed]);
  return (
    <IconButton
      theme={theme}
      hoverBg={armed ? colors.active : colors.hover}
      icon={armed ? "Check" : "Trash2"}
      label={armed ? `Confirm archive of ${count} in Paseo` : `Archive all ${count} in Paseo`}
      selected={armed}
      onPress={() => {
        if (!armed) {
          setArmed(true);
          return;
        }
        setArmed(false);
        onPurge();
      }}
    />
  );
}

/** Drawer content fades and slides in when expanded. */
function SectionBody({ children }: { children: React.ReactNode }) {
  const v = useMountAnim(180);
  return (
    <Animated.View
      style={{ opacity: v, transform: [{ translateY: v.interpolate({ inputRange: [0, 1], outputRange: [-4, 0] }) }] }}
    >
      {children}
    </Animated.View>
  );
}

function EmptyInbox({ theme }: { theme: PluginTheme }) {
  const v = useMountAnim(260);
  return (
    <Animated.View
      style={{
        opacity: v,
        transform: [{ scale: v.interpolate({ inputRange: [0, 1], outputRange: [0.96, 1] }) }],
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        paddingHorizontal: 32,
        paddingVertical: 10,
      }}
    >
      <Icon name="CircleCheck" size={16} color={theme.colors.statusSuccess} />
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: FONT.meta }}>Inbox zero</Text>
    </Animated.View>
  );
}

/**
 * One row = a t3code card: the first line has the title and, on the right, the accent pin (when pinned) with the status; the second line has the project on the left and the PR chip on the right.
 * In All hosts mode the host name sits in muted grey under the project. Everything opens the workspace except the PR chip (opens it on the forge), the pin (unpins) and the three-dot menu button.
 * The three-dot button sits under the status/time and opens the row menu: snooze or wake now, settle or move to inbox, rename, read/unread, pin, copy, open PR and archive workspace.
 */
function Row({
  wsRef,
  section,
  state,
  act,
  props,
  now,
  colors,
  hostLabel,
  openMenu,
  menuOpen,
}: {
  wsRef: WorkspaceRef;
  section: Section;
  state: InboxStateMap;
  act: Act;
  props: PluginSidebarViewProps;
  now: number;
  colors: Colors;
  /** Host name under the project; null unless in All hosts mode. */
  hostLabel: string | null;
  openMenu: (clientX: number, clientY: number, content: MenuContent, rowId?: string) => void;
  /** This row's menu is open, so keep its three-dot visible. */
  menuOpen: boolean;
}) {
  const { theme } = props;
  const paseo = usePaseo();
  const ws = useWorkspace(wsRef);
  const [ref, hovered] = useHover();
  const [snoozeOpen, setSnoozeOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const appear = useMountAnim(220);
  const leave = useRef(new Animated.Value(1)).current;
  const [height, setHeight] = useState<number | null>(null);
  const [leaving, setLeaving] = useState(false);

  /** Slide out and collapse first, then commit the action; the row then appears in its new section (with a fade-in). */
  const exit = useCallback(
    (op: InboxOp, until?: number) => {
      if (leaving) return;
      setLeaving(true);
      setSnoozeOpen(false);
      setRenaming(false);
      tween(leave, 0, 220).start(() => {
        act([wsRef.id], op, until);
        // Most actions move the row to another section (unmounting this one); if it stays put (e.g. settling or unsettling a running agent), spring back.
        setTimeout(() => {
          leave.setValue(1);
          setLeaving(false);
        }, 80);
      });
    },
    [act, leave, leaving, wsRef.id],
  );

  const badge = usePullRequest(wsRef);
  const toast = useToast();
  const copy = (text: string, copied: string) => void copyToClipboard(text).then(() => toast.show(copied), () => toast.error("Copy failed"));
  const rename = (value: string) => {
    setRenaming(false);
    const next = value.trim();
    try {
      void paseo.workspaces.ref(wsRef).setTitle(next || null).catch(() => toast.error("Rename failed"));
    } catch {
      toast.error("Rename failed");
    }
  };
  // Filled in below, once the workspace is known; read when the menu opens.
  const menuContent = useRef<() => MenuContent>(() => ({ groups: [] }));
  useContextMenu(ref, (x, y) => {
    setSnoozeOpen(false);
    setRenaming(false);
    openMenu(x, y, menuContent.current(), wsRef.id);
  });

  if (!ws) return null;

  const e = state[ws.id];
  const active = props.active.workspace?.key === wsRef.key;
  const status = rowStatus(ws, e, section, now);
  const settling = isSettling(ws, e);
  const faded = recedes(ws, e, section);
  const title = ws.title?.trim() || ws.name || "Untitled";
  const pinned = section === "pinned" || e?.pinned === true || ws.pinnedAt != null;
  const muted = theme.colors.foregroundMuted;
  // Sideboard-style row menu: always visible by default, highlighted while hovered or open.
  const lit = hovered || menuOpen;
  const open = () => props.navigation.openWorkspace(wsRef);

  let settleItem: MenuEntry;
  if (section === "settled") {
    settleItem = { icon: "Undo2", label: "Move to inbox", onPress: () => exit("unsettle") };
  } else if (settling) {
    settleItem = { icon: "Undo2", label: "Cancel settle", onPress: () => exit("unsettle") };
  } else {
    settleItem = { icon: "Check", label: "Settle", onPress: () => exit("settle") };
  }

  const triage: MenuEntry[] = [];
  if (section === "snoozed") {
    triage.push({ icon: "AlarmClockOff", label: "Wake now", onPress: () => exit("unsnooze") });
  } else if (section !== "settled") {
    triage.push({
      icon: "Clock",
      label: "Snooze",
      onPress: () => {
        setRenaming(false);
        setSnoozeOpen(true);
      },
    });
  }
  triage.push(settleItem);

  const organize: MenuEntry[] = [
    {
      icon: "Pencil",
      label: "Rename",
      onPress: () => {
        setSnoozeOpen(false);
        setRenaming(true);
      },
    },
    isUnread(e)
      ? { icon: "MailOpen", label: "Mark as read", onPress: () => act([ws.id], "read") }
      : { icon: "Mail", label: "Mark as unread", onPress: () => act([ws.id], "unread") },
    pinned
      ? { icon: "PinOff", label: "Unpin", onPress: () => exit("unpin") }
      : { icon: "Pin", label: "Pin to top", onPress: () => exit("pin") },
  ];

  const links: MenuEntry[] = [];
  if (badge) links.push({ icon: "ExternalLink", label: "Open pull request", onPress: () => void openExternalUrl(badge.url) });
  links.push({ icon: "Copy", label: "Copy path", onPress: () => copy(ws.directory, "Path copied") });
  if (ws.branch) links.push({ icon: "GitBranch", label: "Copy branch name", onPress: () => copy(ws.branch!, "Branch name copied") });

  menuContent.current = () => ({
    groups: [
      triage,
      organize,
      links,
      [{ icon: "Archive", label: "Archive workspace", onPress: () => exit("purge") }],
    ],
  });

  const onLayout = (ev: LayoutChangeEvent) => {
    if (!leaving) setHeight(ev.nativeEvent.layout.height);
  };

  let slot: React.ReactNode;
  if (status) {
    const c = toneColor(theme, status.tone);
    slot = (
      <Pressable accessibilityRole="button" accessibilityLabel={title} onPress={open} style={{ flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 4 }}>
        {status.dot ? (
          <View style={{ width: 13, height: 13, alignItems: "center", justifyContent: "center" }}>
            <View style={{ width: 7, height: 7, borderRadius: 3.5, backgroundColor: c }} />
          </View>
        ) : status.spin ? (
          <Spinning name={status.icon ?? "LoaderCircle"} color={c} />
        ) : (
          <Icon name={status.icon ?? "Circle"} size={13} color={c} />
        )}
        {status.extraIcon ? <Icon name={status.extraIcon} size={13} color={toneColor(theme, status.extraTone ?? status.tone)} /> : null}
        <Text style={{ color: c, fontSize: FONT.meta, fontWeight: "500" }}>{status.text}</Text>
      </Pressable>
    );
  } else if (section === "snoozed" && e?.snoozedUntil) {
    slot = (
      <Pressable accessibilityRole="button" accessibilityLabel={title} onPress={open} style={{ flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 4 }}>
        <Icon name="AlarmClock" size={13} color={muted} />
        <Text style={{ color: muted, fontSize: FONT.meta }}>{snoozeWakeLabel(e.snoozedUntil, now)}</Text>
      </Pressable>
    );
  } else {
    slot = (
      <Pressable accessibilityRole="button" accessibilityLabel={title} onPress={open} style={{ paddingHorizontal: 4 }}>
        <Text style={{ color: muted, fontSize: FONT.meta }}>{relativeTime(activityTime(ws, e), now)}</Text>
      </Pressable>
    );
  }

  return (
    <Animated.View
      style={{
        height: leaving && height != null ? leave.interpolate({ inputRange: [0, 1], outputRange: [0, height] }) : undefined,
        overflow: leaving ? "hidden" : "visible",
      }}
    >
      <Animated.View
        ref={ref}
        onLayout={onLayout}
        style={{
          marginHorizontal: 6,
          opacity: Animated.multiply(appear, leave),
          transform: [
            { translateY: appear.interpolate({ inputRange: [0, 1], outputRange: [6, 0] }) },
            { translateX: leave.interpolate({ inputRange: [0, 1], outputRange: [-28, 0] }) },
          ],
        }}
      >
        <View
          style={[
            { position: "relative", minHeight: MIN_ROW_H, borderRadius: 8, backgroundColor: active ? colors.active : lit ? colors.hover : "transparent" },
            webTransition,
          ]}
        >
          {/* First line: title, then the pin (accent, click to unpin) and status on the right. Read and running titles are dimmed (t3code's recede). */}
          <View style={{ flexDirection: "row", alignItems: "center", paddingLeft: 10, paddingRight: META_RIGHT_INSET, paddingTop: 2, height: LINE1_H }}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={title}
              onPress={open}
              style={{ flex: 1, minWidth: 0, alignSelf: "stretch", justifyContent: "center" }}
            >
              <Text
                numberOfLines={1}
                style={{
                  color: theme.colors.foreground,
                  opacity: section === "working" ? 0.7 : faded ? 0.75 : 1,
                  fontSize: FONT.title,
                  fontWeight: faded ? "400" : "500",
                }}
              >
                {title}
              </Text>
            </Pressable>
            <View style={{ flexDirection: "row", alignItems: "center", height: LINE1_H }}>
              {pinned ? (
                <IconButton theme={theme} hoverBg={colors.active} icon="Pin" label="Unpin" size={12} box={20} iconColor={theme.colors.accent} onPress={() => exit("unpin")} />
              ) : null}
              {slot}
            </View>
          </View>
          {/* Second line: project on the left (opens the workspace, stretching to the PR chip) and the PR on the right (opens it on the forge). In All hosts mode the host sits under the project. */}
          <View style={{ flexDirection: "row", alignItems: hostLabel ? "flex-start" : "center", paddingLeft: 10, paddingRight: ROW_BOTTOM_RIGHT_INSET, paddingTop: 2, paddingBottom: 6 }}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={title}
              onPress={open}
              style={{ flex: 1, minWidth: 0, justifyContent: "center" }}
            >
              <View style={{ flexDirection: "row", alignItems: "center", gap: 4, opacity: section === "working" ? 0.7 : 1 }}>
                <Icon name="Folder" size={12} color={muted} />
                <Text numberOfLines={1} style={{ flexShrink: 1, color: muted, fontSize: FONT.meta }}>
                  {ws.projectDisplayName}
                </Text>
              </View>
              {hostLabel ? (
                <View style={{ flexDirection: "row", alignItems: "center", gap: 4, marginTop: 1, opacity: 0.7 }}>
                  <Icon name="Server" size={12} color={muted} />
                  <Text numberOfLines={1} style={{ flexShrink: 1, color: muted, fontSize: FONT.meta }}>
                    {hostLabel}
                  </Text>
                </View>
              ) : null}
            </Pressable>
            {badge ? <PullRequestChip theme={theme} badge={badge} /> : null}
          </View>
          <RowMenuButton
            theme={theme}
            title={title}
            lit={lit}
            onOpen={(clientX, clientY) => {
              setSnoozeOpen(false);
              setRenaming(false);
              openMenu(clientX, clientY, menuContent.current(), ws.id);
            }}
          />
        </View>
        {renaming ? (
          <RenameInput
            theme={theme}
            colors={colors}
            initial={ws.title?.trim() || ws.name || ""}
            placeholder={ws.name || "Untitled"}
            onSubmit={rename}
            onCancel={() => setRenaming(false)}
          />
        ) : null}
        {snoozeOpen ? (
          <SnoozeChips
            theme={theme}
            colors={colors}
            now={now}
            onPick={(until) => exit("snooze", until)}
          />
        ) : null}
      </Animated.View>
    </Animated.View>
  );
}

/** Three-dot row menu, stacked under the status/time copy. */
function RowMenuButton({
  theme,
  title,
  lit,
  onOpen,
}: {
  theme: PluginTheme;
  title: string;
  lit: boolean;
  onOpen: (clientX: number, clientY: number) => void;
}) {
  const ref = useRef<View | null>(null);
  const label = `More actions for ${title}`;
  useEffect(() => {
    if (Platform.OS === "web") asDom(ref.current)?.setAttribute("title", label);
  }, [label]);
  return (
    <Pressable
      ref={ref}
      accessibilityRole="button"
      accessibilityLabel={label}
      hitSlop={{ right: 4, bottom: 4 }}
      onPress={(event) => {
        if (Platform.OS === "web") {
          const rect = asDom(ref.current)?.getBoundingClientRect();
          if (rect) {
            onOpen(rect.left, rect.bottom);
            return;
          }
        }
        onOpen(event.nativeEvent.pageX, event.nativeEvent.pageY);
      }}
      style={[
        {
          position: "absolute",
          right: ROW_MENU_RIGHT,
          top: ROW_MENU_TOP,
          width: ROW_MENU_SIZE,
          height: ROW_MENU_SIZE,
          zIndex: 1,
          borderRadius: 6,
          alignItems: "center",
          justifyContent: "center",
        },
        webTransition,
      ]}
    >
      <Icon name="MoreHorizontal" size={ROW_MENU_ICON_SIZE} color={lit ? theme.colors.foreground : theme.colors.foregroundMuted} />
    </Pressable>
  );
}

/** The running status icon keeps spinning. */
function Spinning({ name, color }: { name: string; color: string }) {
  const v = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    const a = Animated.loop(Animated.timing(v, { toValue: 1, duration: 1100, easing: Easing.linear, useNativeDriver: false }));
    a.start();
    return () => a.stop();
  }, [v]);
  const rotate = v.interpolate({ inputRange: [0, 1], outputRange: ["0deg", "360deg"] });
  return (
    <Animated.View style={{ transform: [{ rotate }] }}>
      <Icon name={name} size={13} color={color} />
    </Animated.View>
  );
}

/** Second-line right chip: the pull request's state icon and number in the state colour, plus a failure icon only when checks fail; clicking opens it on the forge. Padding reaches the row's right edge, so the area right of the number is part of the chip. */
function PullRequestChip({ theme, badge }: { theme: PluginTheme; badge: PullRequestBadge }) {
  const color = badgeColor(theme, badge.tone);
  return (
    <Pressable
      accessibilityRole="link"
      accessibilityLabel={`Pull request ${badge.number ?? ""}`.trim()}
      onPress={() => void openExternalUrl(badge.url)}
      style={{ flexDirection: "row", alignItems: "center", gap: 4, paddingLeft: 8, paddingTop: 2, paddingBottom: 2 }}
    >
      <Icon name={badge.icon} size={13} color={color} />
      {badge.number != null ? <Text style={{ color, fontSize: FONT.meta, lineHeight: 16 }}>{badge.number}</Text> : null}
      {badge.checks?.tone === "failure" ? <Icon name={badge.checks.icon} size={13} color={badgeColor(theme, badge.checks.tone)} /> : null}
    </Pressable>
  );
}

function badgeColor(theme: PluginTheme, tone: BadgeTone): string {
  const c = theme.colors;
  if (tone === "success") return c.statusSuccess;
  if (tone === "failure") return c.statusDanger;
  if (tone === "pending") return c.statusWarning;
  if (tone === "merged") return PR_MERGED;
  return c.foregroundMuted;
}

interface MenuEntry {
  icon: string;
  label: string;
  onPress: () => void;
}

/** Menu content: related actions grouped under dividers. */
interface MenuContent {
  groups: MenuEntry[][];
}

interface MenuState extends MenuContent {
  /** Position inside the sidebar, where the menu opened. */
  x: number;
  y: number;
  rowId?: string;
}

const MENU_W = 232;
const MENU_ITEM_H = 36;
/** A 1px line plus 4px margins either side. */
const MENU_DIVIDER_H = 9;
const MENU_PAD = 6;

/** Right-click menu: floats over the list at the click, kept inside the sidebar. A click anywhere else, Escape or another right-click closes it. */
function MenuLayer({
  theme,
  colors,
  menu,
  size,
  onClose,
}: {
  theme: PluginTheme;
  colors: Colors;
  menu: MenuState;
  size: { width: number; height: number };
  onClose: () => void;
}) {
  const v = useMountAnim(120);
  const backdrop = useRef<View | null>(null);
  useEffect(() => {
    if (Platform.OS !== "web") return;
    const away = asDom(backdrop.current);
    const doc = asDom(typeof document === "undefined" ? null : document);
    const swallow = (ev: DomEvent) => {
      ev.preventDefault();
      onClose();
    };
    const escape = (ev: DomEvent) => {
      if (ev.key === "Escape") onClose();
    };
    away?.addEventListener("contextmenu", swallow);
    doc?.addEventListener("keydown", escape);
    return () => {
      away?.removeEventListener("contextmenu", swallow);
      doc?.removeEventListener("keydown", escape);
    };
  }, [onClose]);
  const itemCount = menu.groups.reduce((n, group) => n + group.length, 0);
  const dividerCount = Math.max(0, menu.groups.length - 1);
  const height = MENU_PAD * 2 + itemCount * MENU_ITEM_H + dividerCount * MENU_DIVIDER_H;
  const left = Math.max(6, Math.min(menu.x, size.width - MENU_W - 6));
  const top = Math.max(6, Math.min(menu.y, size.height - height - 6));
  const divider = <View style={{ height: 1, marginVertical: 4, marginHorizontal: 4, backgroundColor: theme.colors.border }} />;
  return (
    <>
      <Pressable ref={backdrop} accessibilityLabel="Close menu" onPress={onClose} style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }} />
      <Animated.View
        style={{
          position: "absolute",
          left,
          top,
          width: MENU_W,
          opacity: v,
          paddingVertical: MENU_PAD,
          paddingHorizontal: 4,
          borderRadius: 10,
          borderWidth: 1,
          borderColor: theme.colors.border,
          backgroundColor: theme.colors.surface1,
          boxShadow: "0 8px 24px rgba(0,0,0,0.25)",
        }}
      >
        {menu.groups.map((group, gi) => (
          <View key={gi}>
            {gi > 0 ? divider : null}
            {group.map((it) => (
              <MenuItem
                key={it.label}
                theme={theme}
                colors={colors}
                item={it}
                onPress={() => {
                  onClose();
                  it.onPress();
                }}
              />
            ))}
          </View>
        ))}
      </Animated.View>
    </>
  );
}

function MenuItem({ theme, colors, item, onPress }: { theme: PluginTheme; colors: Colors; item: MenuEntry; onPress: () => void }) {
  const [ref, hover] = useHover();
  const iconColor = hover ? theme.colors.foreground : theme.colors.foregroundMuted;
  return (
    <Animated.View ref={ref}>
      <Pressable
        accessibilityRole="menuitem"
        accessibilityLabel={item.label}
        onPress={onPress}
        style={[
          { height: MENU_ITEM_H, flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 10, borderRadius: 6, backgroundColor: hover ? colors.hover : "transparent" },
          webTransition,
        ]}
      >
        <Icon name={item.icon} size={16} color={iconColor} />
        <Text numberOfLines={1} style={{ flex: 1, color: theme.colors.foreground, fontSize: FONT.title }}>
          {item.label}
        </Text>
      </Pressable>
    </Animated.View>
  );
}

/** Snooze menu: presets in two equal columns (label on the left, wake time on the right); the last cell is custom (hours / days). */
function SnoozeChips({
  theme,
  colors,
  now,
  onPick,
}: {
  theme: PluginTheme;
  colors: Colors;
  now: number;
  onPick: (until: number) => void;
}) {
  const presets = useMemo(() => resolveSnoozePresets(now), [now]);
  const [custom, setCustom] = useState(false);
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, paddingHorizontal: 8, paddingTop: 2, paddingBottom: 8 }}>
      {presets.map((o, i) => (
        <Chip
          key={o.id}
          theme={theme}
          colors={colors}
          label={o.label}
          when={o.when}
          delay={i * 30}
          // Recompute at click time so a menu left open doesn't drift.
          onPress={() => onPick(resolveSnoozePresets(Date.now()).find((p) => p.id === o.id)?.until ?? o.until)}
        />
      ))}
      {custom ? (
        <CustomSnooze theme={theme} colors={colors} onPick={onPick} />
      ) : (
        <Chip theme={theme} colors={colors} label="Custom" when="" icon="SlidersHorizontal" wide delay={presets.length * 30} onPress={() => setCustom(true)} />
      )}
    </View>
  );
}

function Chip({
  theme,
  colors,
  label,
  when,
  icon,
  wide,
  delay,
  onPress,
}: {
  theme: PluginTheme;
  colors: Colors;
  label: string;
  when: string;
  icon?: string;
  wide?: boolean;
  delay: number;
  onPress: () => void;
}) {
  const v = useMountAnim(160, delay);
  const [ref, hover] = useHover();
  const fg = hover ? theme.colors.foreground : theme.colors.foregroundMuted;
  return (
    <Animated.View
      ref={ref}
      style={{
        flexBasis: wide ? "100%" : "40%",
        flexGrow: 1,
        opacity: v,
        transform: [{ translateY: v.interpolate({ inputRange: [0, 1], outputRange: [-4, 0] }) }],
      }}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Snooze: ${label}`}
        onPress={onPress}
        style={[
          {
            height: CHIP_H,
            flexDirection: "row",
            alignItems: "center",
            justifyContent: wide ? "center" : "space-between",
            gap: 6,
            paddingHorizontal: 10,
            borderRadius: 8,
            borderWidth: 1,
            borderColor: theme.colors.border,
            backgroundColor: hover ? colors.hover : "transparent",
          },
          webTransition,
        ]}
      >
        {icon ? <Icon name={icon} size={13} color={fg} /> : null}
        <Text numberOfLines={1} style={{ color: fg, fontSize: FONT.chip }}>
          {label}
        </Text>
        {when ? (
          <Text numberOfLines={1} style={{ color: theme.colors.foregroundMuted, opacity: 0.8, fontSize: FONT.chip }}>
            {when}
          </Text>
        ) : null}
      </Pressable>
    </Animated.View>
  );
}

/** Custom: type a number, pick hours or days, press Enter or ✓. */
function CustomSnooze({ theme, colors, onPick }: { theme: PluginTheme; colors: Colors; onPick: (until: number) => void }) {
  const [text, setText] = useState("");
  const [unit, setUnit] = useState<SnoozeUnit>("hour");
  const v = useMountAnim(160);
  const amount = Number(text);
  const valid = Number.isFinite(amount) && amount > 0;
  const submit = () => {
    if (valid) onPick(customSnoozeUntil(amount, unit, Date.now()));
  };
  const c = theme.colors;
  return (
    <Animated.View
      style={{
        flexBasis: "100%",
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        opacity: v,
        transform: [{ translateY: v.interpolate({ inputRange: [0, 1], outputRange: [-4, 0] }) }],
      }}
    >
      <TextInput
        autoFocus
        value={text}
        onChangeText={(t) => setText(t.replace(/[^\d.]/g, ""))}
        onSubmitEditing={submit}
        keyboardType="decimal-pad"
        placeholder="Amount"
        placeholderTextColor={c.foregroundMuted}
        style={{
          flex: 1,
          minWidth: 0,
          height: CHIP_H,
          paddingHorizontal: 10,
          borderRadius: 8,
          borderWidth: 1,
          borderColor: c.border,
          color: c.foreground,
          fontSize: FONT.chip,
        }}
      />
      <View style={{ flexDirection: "row", height: CHIP_H, borderRadius: 8, borderWidth: 1, borderColor: c.border, overflow: "hidden" }}>
        {(["hour", "day"] as const).map((u) => (
          <Pressable
            key={u}
            accessibilityRole="button"
            accessibilityLabel={u === "hour" ? "Hours" : "Days"}
            onPress={() => setUnit(u)}
            style={[
              { paddingHorizontal: 10, justifyContent: "center", backgroundColor: unit === u ? colors.active : "transparent" },
              webTransition,
            ]}
          >
            <Text style={{ color: unit === u ? c.foreground : c.foregroundMuted, fontSize: FONT.chip }}>{u === "hour" ? "Hours" : "Days"}</Text>
          </Pressable>
        ))}
      </View>
      <IconButton theme={theme} hoverBg={colors.active} icon="Check" label="Confirm" size={15} box={CHIP_H} onPress={submit} />
    </Animated.View>
  );
}

/** Rename: type a workspace title, press Enter or ✓. Empty restores Paseo's default workspace name. */
function RenameInput({
  theme,
  colors,
  initial,
  placeholder,
  onSubmit,
  onCancel,
}: {
  theme: PluginTheme;
  colors: Colors;
  initial: string;
  placeholder: string;
  onSubmit: (value: string) => void;
  onCancel: () => void;
}) {
  const [text, setText] = useState(initial);
  const v = useMountAnim(160);
  const c = theme.colors;
  return (
    <Animated.View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        paddingHorizontal: 8,
        paddingTop: 2,
        paddingBottom: 8,
        opacity: v,
        transform: [{ translateY: v.interpolate({ inputRange: [0, 1], outputRange: [-4, 0] }) }],
      }}
    >
      <TextInput
        autoFocus
        selectTextOnFocus
        value={text}
        onChangeText={setText}
        onSubmitEditing={() => onSubmit(text)}
        placeholder={placeholder}
        placeholderTextColor={c.foregroundMuted}
        accessibilityLabel="Workspace name"
        style={{
          flex: 1,
          minWidth: 0,
          height: CHIP_H,
          paddingHorizontal: 10,
          borderRadius: 8,
          borderWidth: 1,
          borderColor: c.border,
          color: c.foreground,
          fontSize: FONT.chip,
        }}
      />
      <IconButton theme={theme} hoverBg={colors.active} icon="Check" label="Save name" size={15} box={CHIP_H} onPress={() => onSubmit(text)} />
      <IconButton theme={theme} hoverBg={colors.active} icon="X" label="Cancel rename" size={15} box={CHIP_H} onPress={onCancel} />
    </Animated.View>
  );
}

function IconButton({
  theme,
  hoverBg,
  icon,
  label,
  onPress,
  selected,
  size = 16,
  box,
  iconColor,
}: {
  theme: PluginTheme;
  hoverBg: string;
  icon: string;
  label: string;
  onPress: () => void;
  selected?: boolean;
  size?: number;
  /** Button square size; defaults to the icon size plus 12. */
  box?: number;
  /** Fixed icon colour (e.g. the accent pin); otherwise dimmed until hovered. */
  iconColor?: string;
}) {
  const [ref, hover] = useHover();
  const press = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    // On web, show the native tooltip so hovering explains the button.
    if (Platform.OS === "web") asDom(ref.current)?.setAttribute("title", label);
  }, [ref, label]);
  const lit = hover || selected;
  return (
    <Animated.View ref={ref} style={{ transform: [{ scale: press }] }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        onPress={onPress}
        onPressIn={() => tween(press, 0.86, 80).start()}
        onPressOut={() => Animated.spring(press, { toValue: 1, friction: 4, tension: 220, useNativeDriver: false }).start()}
        hitSlop={4}
        style={[
          {
            width: box ?? size + 12,
            height: box ?? size + 12,
            borderRadius: 6,
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: lit ? hoverBg : "transparent",
          },
          webTransition,
        ]}
      >
        <Icon name={icon} size={size} color={iconColor ?? (lit ? theme.colors.foreground : theme.colors.foregroundMuted)} />
      </Pressable>
    </Animated.View>
  );
}
