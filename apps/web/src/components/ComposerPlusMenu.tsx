import { useEffect, useRef } from "react";
import { useAnimatedPresence } from "../lib/motion";
import { CameraIcon, PaperclipIcon, PlusIcon, SlashIcon, SlidersIcon } from "./Icons";

export interface ComposerPlusMenuProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  hasCommands: boolean;
  hasOptions?: boolean;
  optionsSummary?: string;
  hidden: boolean;
  className: string;
  onCamera: () => void;
  onAttachFile: () => void;
  onCommands: () => void;
  onOptions?: () => void;
}

const MENU_ITEM_CLS =
  "touch-target state-transition flex w-full items-center gap-3 rounded-xl px-3 text-left text-sm text-[var(--text-primary)] hover:bg-[var(--surface-subtle)] focus-visible:bg-[var(--surface-subtle)]";

export function ComposerPlusMenu({
  open,
  onOpenChange,
  hasCommands,
  hasOptions = false,
  optionsSummary,
  hidden,
  className,
  onCamera,
  onAttachFile,
  onCommands,
  onOptions,
}: ComposerPlusMenuProps) {
  const menuWrapRef = useRef<HTMLDivElement | null>(null);
  const plusButtonRef = useRef<HTMLButtonElement | null>(null);
  const menuPresence = useAnimatedPresence(open);
  const menuVisualState = open && menuPresence.visible ? "open" : "closed";

  // `+` menu: Esc and outside press close it (Esc never stops a run); focus lands on the first item.
  useEffect(() => {
    if (!open) return;
    menuWrapRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onOpenChange(false);
        plusButtonRef.current?.focus();
      }
    };
    const onPointerDown = (event: globalThis.PointerEvent) => {
      if (!menuWrapRef.current?.contains(event.target as Node)) {
        onOpenChange(false);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, [open, onOpenChange]);

  return (
    <div ref={menuWrapRef} className={`relative ${hidden ? "hidden" : ""} ${className}`}>
      <button
        ref={plusButtonRef}
        type="button"
        data-testid="composer-plus-button"
        aria-label="Add"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => onOpenChange(!open)}
        className="touch-target state-transition flex items-center justify-center rounded-full text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
      >
        <PlusIcon size={22} />
      </button>
      {menuPresence.mounted ? (
        <div
          role="menu"
          aria-label="Add to message"
          aria-hidden={!open || undefined}
          data-testid="composer-plus-menu"
          data-state={menuVisualState}
          className={`popover-panel absolute bottom-full left-0 z-30 mb-2 w-60 rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-composer)] p-1.5 [box-shadow:var(--shadow-float)]${
            open ? "" : " pointer-events-none"
          }`}
        >
          <button
            type="button"
            role="menuitem"
            data-testid="attach-camera-button"
            onClick={() => {
              onOpenChange(false);
              onCamera();
            }}
            className={MENU_ITEM_CLS}
          >
            <CameraIcon size={20} />
            Take photo
          </button>
          <button
            type="button"
            role="menuitem"
            data-testid="attach-file-button"
            onClick={() => {
              onOpenChange(false);
              onAttachFile();
            }}
            className={MENU_ITEM_CLS}
          >
            <PaperclipIcon size={20} />
            Attach file or photo
          </button>
          {hasCommands ? (
            <button
              type="button"
              role="menuitem"
              data-testid="attach-commands-button"
              onClick={() => {
                onOpenChange(false);
                onCommands();
              }}
              className={MENU_ITEM_CLS}
            >
              <SlashIcon size={20} />
              Commands
            </button>
          ) : null}
          {hasOptions && onOptions ? (
            <button
              type="button"
              role="menuitem"
              data-testid="plus-menu-options-button"
              onClick={() => {
                onOpenChange(false);
                onOptions();
              }}
              className={MENU_ITEM_CLS}
            >
              <SlidersIcon size={18} />
              <span className="flex-1 truncate">Options</span>
              {optionsSummary ? (
                <span className="max-w-[8rem] truncate text-xs text-[var(--text-muted)]">
                  {optionsSummary}
                </span>
              ) : null}
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
