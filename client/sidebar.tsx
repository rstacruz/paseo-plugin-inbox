// Inbox Panel sidebar view: replaces Paseo's default sidebar list and groups workspaces into Pinned, Inbox, Running, Snoozed and Archived.
// State comes from the plugin server (subscription push); this view only reads it and sends actions. Only the Archived header's bin writes Paseo's archive.
// Layout, statuses, hover actions and snooze presets follow t3code. Differences: an unread agent is marked read after being open for a while (it stays in the inbox until ✓), and buttons are icon-only.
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
  settled: "Archived",
};
// Like t3code: Archived shows 10 at first, and "Show more" adds 25 at a time.
const SETTLED_INITIAL = 10;
const SETTLED_PAGE = 25;
/** An unread agent you have open is marked read after this long. */
const READ_AFTER_MS = 5000;
const SHELVES: readonly Section[] = ["working", "snoozed", "settled"];
const FONT = { title: 14, meta: 12, section: 13, chip: 12 };
/** Fixed height for the first line, so swapping status text and hover buttons keeps the row height. */
const LINE1_H = 28;
/** GitHub's merged-PR purple (not the theme accent, which reads as gold in some themes). */
const PR_MERGED = "#a371f7";
const ACTION_BOX = 24;
const CHIP_H = 30;
/** Sideboard-style row menu: a three-dot button in the bottom-right corner, below the status/timestamp. */
const ROW_MENU_SIZE = 28;
const ROW_MENU_ICON_SIZE = 15;
const ROW_MENU_RIGHT = 4;
const ROW_MENU_BOTTOM = 2;
/** Title-line meta right inset, so the pin/status line up over the menu icon. */
const META_RIGHT_INSET = (ROW_MENU_SIZE - ROW_MENU_ICON_SIZE) / 2;
/** Right inset on the second line so the PR chip sits close to the menu button. */
const ROW_BOTTOM_RIGHT_INSET = ROW_MENU_RIGHT + ROW_MENU_SIZE + 2;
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
function usePullRequest(wsRef: WorkspaceRef): PullRequestBadge | null {
  const paseo = usePaseo();
  const [badge, setBadge] = useState<PullRequestBadge | null>(null);
  useEffect(() => {
    const handle = paseo.workspaces.ref(wsRef);
    let alive = true;
    const read = () => {
      if (!alive) return;
      const next = pullRequestBadge(handle.current()?.githubRuntime?.pullRequest);
      setBadge((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
    };
    // A handle made from an id has no record until it is fetched.
    void handle.refresh().then(read, () => {});
    const unsubscribe = handle.subscribe(read);
    return () => {
      alive = false;
      unsubscribe();
    };
  }, [paseo, wsRef.key]);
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

/** Status colors follow t3code: needs you amber, running sky blue, failed red, done green, woke uses the accent. */
function toneColor(theme: PluginTheme, tone: StatusTone): string {
  const c = theme.colors;
  if (tone === "approval") return c.statusWarning;
  if (tone === "working") return "#38bdf8";
  if (tone === "failed") return c.statusDanger;
  if (tone === "done") return c.statusSuccess;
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
  const openMenu = useCallback((clientX: number, clientY: number, items: MenuEntry[], rowId?: string) => {
    if (Platform.OS === "web") {
      const rect = asDom(rootRef.current)?.getBoundingClientRect();
      setMenu({ x: clientX - (rect?.left ?? 0), y: clientY - (rect?.top ?? 0), items, rowId });
      return;
    }
    rootRef.current?.measure?.((_x, _y, _width, _height, pageX, pageY) => {
      setMenu({ x: clientX - pageX, y: clientY - pageY, items, rowId });
    });
  }, []);
  // Running, Snoozed and Archived are drawers pinned to the bottom of the sidebar; Running starts expanded, the other two collapsed.
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({ working: false, snoozed: true, settled: true });
  const firstShelf = SHELVES.find((sec) => (bySection.get(sec)?.length ?? 0) > 0);
  // For "Archive all", rows slide out one after another, then everything is committed at once.
  const [sweeping, setSweeping] = useState<ReadonlySet<string>>(new Set());
  const [settledShown, setSettledShown] = useState(SETTLED_INITIAL);
  const sectionTrailing = (section: Section, refs: readonly WorkspaceRef[]): React.ReactNode => {
    if (section !== "inbox" && section !== "settled") return null;
    const ids = refs.map((r) => r.id);
    if (ids.length === 0) return null;
    if (section === "inbox") {
      return (
        <IconButton
          theme={theme}
          hoverBg={colors.hover}
          icon="CheckCheck"
          label="Mark all done (archive)"
          onPress={() => {
            setSweeping(new Set(ids));
            setTimeout(() => {
              act(ids, "settle");
              setSweeping(new Set());
            }, Math.min(ids.length, 8) * 35 + 220);
          }}
        />
      );
    }
    return <PurgeButton theme={theme} colors={colors} count={ids.length} onPurge={() => act(ids, "purge")} />;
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
                {shown.map((ref, i) => (
                  <Row
                    key={ref.key}
                    wsRef={ref}
                    section={section}
                    state={state}
                    act={act}
                    props={props}
                    now={now}
                    colors={colors}
                    sweepDelay={sweeping.has(ref.id) ? Math.min(i, 8) * 35 : null}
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
 * One row = a t3code card: the first line has the title (with a pin icon when pinned) and the status on the right; the second line has the project on the left and the PR on the right.
 * In All hosts mode the host name sits in muted grey under the project. Everything opens the workspace except the PR chip (opens it on the forge) and the pin / hover buttons.
 * On hover the status is replaced by two icons: snooze and done (Archived shows move to inbox; Snoozed shows wake now).
 */
function Row({
  wsRef,
  section,
  state,
  act,
  props,
  now,
  colors,
  sweepDelay,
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
  sweepDelay: number | null;
  /** Host name under the project; null unless in All hosts mode. */
  hostLabel: string | null;
  openMenu: (clientX: number, clientY: number, items: MenuEntry[], rowId?: string) => void;
  /** This row's menu is open, so keep its three-dot visible. */
  menuOpen: boolean;
}) {
  const { theme } = props;
  const ws = useWorkspace(wsRef);
  const [ref, hovered] = useHover();
  const [expanded, setExpanded] = useState(false);
  const [snoozeOpen, setSnoozeOpen] = useState(false);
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
      tween(leave, 0, 220).start(() => {
        act([wsRef.id], op, until);
        // Most actions move the row to another section (unmounting this one); if it stays put (e.g. archiving a running agent), spring back.
        setTimeout(() => {
          leave.setValue(1);
          setLeaving(false);
        }, 80);
      });
    },
    [act, leave, leaving, wsRef.id],
  );

  // Archive all: staggered slide-out (the parent commits the actions).
  useEffect(() => {
    if (sweepDelay == null) return;
    setLeaving(true);
    const a = Animated.sequence([Animated.delay(sweepDelay), tween(leave, 0, 200)]);
    a.start();
    return () => {
      a.stop();
      leave.setValue(1);
      setLeaving(false);
    };
  }, [sweepDelay, leave]);

  const badge = usePullRequest(wsRef);
  const toast = useToast();
  const copy = (text: string, done: string) => void copyToClipboard(text).then(() => toast.show(done), () => toast.error("Copy failed"));
  // Filled in below, once the workspace is known; read when the menu opens.
  const menuItems = useRef<() => MenuEntry[]>(() => []);
  useContextMenu(ref, (x, y) => {
    setSnoozeOpen(false);
    openMenu(x, y, menuItems.current(), wsRef.id);
  });

  if (!ws) return null;

  const e = state[ws.id];
  const active = props.active.workspace?.key === wsRef.key;
  const status = rowStatus(ws, e, section, now);
  const faded = recedes(ws, e, section);
  const title = ws.title?.trim() || ws.name || "Untitled";
  const showActions = (hovered || expanded || snoozeOpen) && !leaving;
  const pinned = section === "pinned";
  const muted = theme.colors.foregroundMuted;
  // Sideboard-style row menu: always visible by default, highlighted while hovered or open.
  const lit = hovered || menuOpen;
  const open = () => props.navigation.openWorkspace(wsRef);
  const toggleExpanded = () => setExpanded((v) => !v);

  menuItems.current = () => [
    { icon: "Copy", label: "Copy path", onPress: () => copy(ws.directory, "Path copied") },
    ...(ws.branch ? [{ icon: "Copy", label: "Copy branch name", onPress: () => copy(ws.branch!, "Branch name copied") }] : []),
    ...(badge ? [{ icon: "ExternalLink", label: "Open pull request", onPress: () => void openExternalUrl(badge.url) }] : []),
    isUnread(e)
      ? { icon: "MailOpen", label: "Mark as read", onPress: () => act([ws.id], "read") }
      : { icon: "Mail", label: "Mark as unread", onPress: () => act([ws.id], "unread") },
    pinned
      ? { icon: "PinOff", label: "Unpin", onPress: () => exit("unpin") }
      : { icon: "Pin", label: "Pin to top", onPress: () => exit("pin") },
    { icon: "Archive", label: "Archive workspace", onPress: () => exit("purge") },
  ];

  const onLayout = (ev: LayoutChangeEvent) => {
    if (!leaving) setHeight(ev.nativeEvent.layout.height);
  };

  let slot: React.ReactNode;
  if (showActions) {
    slot = (
      <RowActions
        theme={theme}
        colors={colors}
        section={section}
        snoozeOpen={snoozeOpen}
        onSnoozeToggle={() => setSnoozeOpen((v) => !v)}
        exit={exit}
      />
    );
  } else if (status) {
    const c = toneColor(theme, status.tone);
    slot = (
      <Pressable accessibilityRole="button" accessibilityLabel={title} onPress={open} onLongPress={toggleExpanded} style={{ flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 4 }}>
        {status.spin ? <Spinning name={status.icon} color={c} /> : <Icon name={status.icon} size={13} color={c} />}
        <Text style={{ color: c, fontSize: FONT.meta, fontWeight: "500" }}>{status.text}</Text>
      </Pressable>
    );
  } else if (section === "snoozed" && e?.snoozedUntil) {
    slot = (
      <Pressable accessibilityRole="button" accessibilityLabel={title} onPress={open} onLongPress={toggleExpanded} style={{ flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 4 }}>
        <Icon name="AlarmClock" size={13} color={muted} />
        <Text style={{ color: muted, fontSize: FONT.meta }}>{snoozeWakeLabel(e.snoozedUntil, now)}</Text>
      </Pressable>
    );
  } else {
    slot = (
      <Pressable accessibilityRole="button" accessibilityLabel={title} onPress={open} onLongPress={toggleExpanded} style={{ paddingHorizontal: 4 }}>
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
          {/* First line: title, then the pin (accent, click to unpin) and status / action buttons on the right (buttons sit outside the row Pressables so hover isn't lost). Read and running titles are dimmed (t3code's recede). */}
          <View style={{ flexDirection: "row", alignItems: "center", paddingLeft: 10, paddingRight: META_RIGHT_INSET, paddingTop: 2, height: LINE1_H }}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={title}
              onPress={open}
              onLongPress={toggleExpanded}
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
          <View style={{ flexDirection: "row", alignItems: hostLabel ? "flex-start" : "center", paddingLeft: 10, paddingRight: ROW_BOTTOM_RIGHT_INSET, paddingBottom: 6 }}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={title}
              onPress={open}
              onLongPress={toggleExpanded}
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
          <RowMenuButton theme={theme} title={title} lit={lit} onOpen={(clientX, clientY) => openMenu(clientX, clientY, menuItems.current(), ws.id)} />
        </View>
        {snoozeOpen ? (
          <SnoozeChips
            theme={theme}
            colors={colors}
            now={now}
            onPick={(until) => {
              setExpanded(false);
              exit("snooze", until);
            }}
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
      style={{ flexDirection: "row", alignItems: "center", gap: 4, paddingLeft: 8, paddingRight: 4, paddingTop: 2, paddingBottom: 2 }}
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

interface MenuState {
  /** Position inside the sidebar, where the menu opened. */
  x: number;
  y: number;
  items: MenuEntry[];
  /** Row whose menu is open, so its three-dot stays visible while the pointer is on the backdrop. */
  rowId?: string;
}

const MENU_W = 210;
const MENU_ITEM_H = 30;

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
  const height = menu.items.length * MENU_ITEM_H + 10;
  const left = Math.max(6, Math.min(menu.x, size.width - MENU_W - 6));
  const top = Math.max(6, Math.min(menu.y, size.height - height - 6));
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
          padding: 4,
          borderRadius: 10,
          borderWidth: 1,
          borderColor: theme.colors.border,
          backgroundColor: theme.colors.surface1,
          boxShadow: "0 8px 24px rgba(0,0,0,0.25)",
        }}
      >
        {menu.items.map((it) => (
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
      </Animated.View>
    </>
  );
}

function MenuItem({ theme, colors, item, onPress }: { theme: PluginTheme; colors: Colors; item: MenuEntry; onPress: () => void }) {
  const [ref, hover] = useHover();
  const fg = hover ? theme.colors.foreground : theme.colors.foregroundMuted;
  return (
    <Animated.View ref={ref}>
      <Pressable
        accessibilityRole="menuitem"
        accessibilityLabel={item.label}
        onPress={onPress}
        style={[
          { height: 30, flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 8, borderRadius: 6, backgroundColor: hover ? colors.hover : "transparent" },
          webTransition,
        ]}
      >
        <Icon name={item.icon} size={14} color={fg} />
        <Text numberOfLines={1} style={{ color: fg, fontSize: FONT.chip + 1 }}>
          {item.label}
        </Text>
      </Pressable>
    </Animated.View>
  );
}

/** Hover actions: like t3code, just two (snooze and done). They fade and slide in slightly from the right; no text, a tooltip on hover. */
function RowActions({
  theme,
  colors,
  section,
  snoozeOpen,
  onSnoozeToggle,
  exit,
}: {
  theme: PluginTheme;
  colors: Colors;
  section: Section;
  snoozeOpen: boolean;
  onSnoozeToggle: () => void;
  exit: (op: InboxOp, until?: number) => void;
}) {
  const v = useMountAnim(140);
  return (
    <Animated.View
      style={{
        flexDirection: "row",
        gap: 2,
        opacity: v,
        transform: [{ translateX: v.interpolate({ inputRange: [0, 1], outputRange: [6, 0] }) }],
      }}
    >
      {section === "snoozed" ? (
        <IconButton theme={theme} hoverBg={colors.active} icon="AlarmClockOff" label="Wake now" size={15} box={ACTION_BOX} onPress={() => exit("unsnooze")} />
      ) : section !== "settled" ? (
        <IconButton theme={theme} hoverBg={colors.active} icon="Clock" label="Snooze" selected={snoozeOpen} size={15} box={ACTION_BOX} onPress={onSnoozeToggle} />
      ) : null}
      {section === "settled" ? (
        <IconButton theme={theme} hoverBg={colors.active} icon="Undo2" label="Move to inbox" size={15} box={ACTION_BOX} onPress={() => exit("unsettle")} />
      ) : (
        <IconButton theme={theme} hoverBg={colors.active} icon="Check" label="Done (archive)" size={15} box={ACTION_BOX} onPress={() => exit("settle")} />
      )}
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
