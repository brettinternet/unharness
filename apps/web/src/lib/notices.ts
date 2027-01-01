export const ROUTINE_NOTICE_DURATION_MS = 4_000;
export const ACTION_NOTICE_DURATION_MS = 6_500;
export const DEFAULT_MAX_VISIBLE_NOTICES = 3;

export interface NoticeAction {
  label: string;
  onAction: () => void;
}

export interface NoticeInput {
  id?: string;
  message: string;
  action?: NoticeAction;
  durationMs?: number;
}

export interface NoticeItem {
  readonly id: string;
  readonly message: string;
  readonly action?: NoticeAction;
  readonly protected: boolean;
  readonly durationMs: number;
  readonly remainingMs: number;
  readonly paused: boolean;
}

type TimeoutHandle = ReturnType<typeof globalThis.setTimeout>;

export interface NoticeManagerOptions {
  maxVisible?: number;
  now?: () => number;
  setTimeoutFn?: (fn: () => void, ms: number) => TimeoutHandle;
  clearTimeoutFn?: (handle: TimeoutHandle) => void;
}

interface InternalNoticeEntry {
  item: NoticeItem;
  hovered: boolean;
  focused: boolean;
  startedAtMs: number | null;
  timer: TimeoutHandle | null;
}

export function isProtectedNoticeAction(action?: NoticeAction): boolean {
  return Boolean(action && action.label.trim().length > 0);
}

/**
 * Lightweight edge-notice queue with:
 * - hold-on-hover and hold-on-focus dismiss timers (resumes only when both clear)
 * - eviction protection for labeled Undo/action notices under routine notice bursts
 * - `useSyncExternalStore`-compatible snapshot subscriptions
 */
export class NoticeManager {
  private readonly maxVisible: number;
  private readonly now: () => number;
  private readonly setTimeoutFn: (fn: () => void, ms: number) => TimeoutHandle;
  private readonly clearTimeoutFn: (handle: TimeoutHandle) => void;
  private readonly entries: InternalNoticeEntry[] = [];
  private readonly listeners = new Set<() => void>();
  private snapshot: readonly NoticeItem[] = [];
  private nextId = 1;

  constructor(options: NoticeManagerOptions = {}) {
    this.maxVisible = Math.max(1, Math.floor(options.maxVisible ?? DEFAULT_MAX_VISIBLE_NOTICES));
    this.now = options.now ?? (() => Date.now());
    this.setTimeoutFn = options.setTimeoutFn ?? ((fn, ms) => globalThis.setTimeout(fn, ms));
    this.clearTimeoutFn = options.clearTimeoutFn ?? ((handle) => globalThis.clearTimeout(handle));
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): readonly NoticeItem[] => this.snapshot;

  push(input: NoticeInput): string | null {
    const message = input.message.trim();
    if (!message) return null;

    const id = input.id ?? `notice_${this.nextId++}`;
    const isProtected = isProtectedNoticeAction(input.action);
    const defaultDuration = isProtected ? ACTION_NOTICE_DURATION_MS : ROUTINE_NOTICE_DURATION_MS;
    const durationMs = Math.max(0, Math.floor(input.durationMs ?? defaultDuration));

    const existing = this.entries.find((entry) => entry.item.id === id);
    if (existing) {
      this.clearEntryTimer(existing);
      const held = existing.hovered || existing.focused;
      existing.item = {
        id,
        message,
        action: input.action,
        protected: isProtected,
        durationMs,
        remainingMs: durationMs,
        paused: held,
      };
      existing.startedAtMs = null;
      if (!held) {
        this.scheduleEntry(existing);
      }
      this.emit();
      return id;
    }

    if (this.entries.length >= this.maxVisible) {
      const routineIdx = this.entries.findIndex((entry) => !entry.item.protected);
      if (routineIdx !== -1) {
        const [evicted] = this.entries.splice(routineIdx, 1);
        if (evicted) this.clearEntryTimer(evicted);
      } else if (isProtected) {
        const evicted = this.entries.shift();
        if (evicted) this.clearEntryTimer(evicted);
      } else {
        // All visible slots hold protected Undo/action notices; refuse to evict them for a routine notice.
        return null;
      }
    }

    const entry: InternalNoticeEntry = {
      item: {
        id,
        message,
        action: input.action,
        protected: isProtected,
        durationMs,
        remainingMs: durationMs,
        paused: false,
      },
      hovered: false,
      focused: false,
      startedAtMs: null,
      timer: null,
    };

    this.entries.push(entry);
    this.scheduleEntry(entry);
    this.emit();
    return id;
  }

  setHovered(id: string, hovered: boolean): void {
    const entry = this.entries.find((e) => e.item.id === id);
    if (!entry || entry.hovered === hovered) return;
    entry.hovered = hovered;
    this.syncHoldState(entry);
  }

  setFocused(id: string, focused: boolean): void {
    const entry = this.entries.find((e) => e.item.id === id);
    if (!entry || entry.focused === focused) return;
    entry.focused = focused;
    this.syncHoldState(entry);
  }

  triggerAction(id: string): boolean {
    const entry = this.entries.find((e) => e.item.id === id);
    const action = entry?.item.action;
    if (!entry || !action) return false;
    this.dismiss(id);
    action.onAction();
    return true;
  }

  dismiss(id: string): void {
    const idx = this.entries.findIndex((e) => e.item.id === id);
    if (idx === -1) return;
    const [removed] = this.entries.splice(idx, 1);
    if (removed) this.clearEntryTimer(removed);
    this.emit();
  }

  clear(): void {
    if (this.entries.length === 0) return;
    for (const entry of this.entries) {
      this.clearEntryTimer(entry);
    }
    this.entries.length = 0;
    this.emit();
  }

  private syncHoldState(entry: InternalNoticeEntry): void {
    const shouldPause = entry.hovered || entry.focused;
    if (shouldPause === entry.item.paused) {
      return;
    }

    if (shouldPause) {
      const elapsed = entry.startedAtMs !== null ? Math.max(0, this.now() - entry.startedAtMs) : 0;
      const remainingMs = Math.max(0, entry.item.remainingMs - elapsed);
      this.clearEntryTimer(entry);
      entry.startedAtMs = null;
      entry.item = {
        ...entry.item,
        remainingMs,
        paused: true,
      };
      this.emit();
      return;
    }

    entry.item = {
      ...entry.item,
      paused: false,
    };
    if (entry.item.remainingMs <= 0) {
      this.dismiss(entry.item.id);
      return;
    }
    this.scheduleEntry(entry);
    this.emit();
  }

  private scheduleEntry(entry: InternalNoticeEntry): void {
    this.clearEntryTimer(entry);
    entry.startedAtMs = this.now();
    entry.timer = this.setTimeoutFn(() => {
      entry.timer = null;
      this.dismiss(entry.item.id);
    }, entry.item.remainingMs);
  }

  private clearEntryTimer(entry: InternalNoticeEntry): void {
    if (entry.timer !== null) {
      this.clearTimeoutFn(entry.timer);
      entry.timer = null;
    }
  }

  private emit(): void {
    this.snapshot = this.entries.map((entry) => entry.item);
    for (const listener of this.listeners) {
      listener();
    }
  }
}

/** The app's one notice queue: the shell renders it, and lazy chunks push into it. */
export const edgeNotices = new NoticeManager();
