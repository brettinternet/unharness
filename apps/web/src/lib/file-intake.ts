import { extractFilesFromDataTransfer, hasFilesInDataTransfer } from "./attachment-helpers";

/** Full-window file drag-and-drop. Loaded after first paint. Returns the uninstall. */
export function installFileDrop(
  setActive: (active: boolean) => void,
  attach: (files: File[]) => void,
): () => void {
  let depth = 0;

  const onDragEnter = (event: DragEvent) => {
    if (!hasFilesInDataTransfer(event.dataTransfer)) return;
    event.preventDefault();
    depth += 1;
    setActive(true);
  };

  const onDragOver = (event: DragEvent) => {
    if (!hasFilesInDataTransfer(event.dataTransfer)) return;
    event.preventDefault();
    if (event.dataTransfer) {
      event.dataTransfer.dropEffect = "copy";
    }
  };

  const resetDrop = () => {
    depth = 0;
    setActive(false);
  };

  const onDragLeave = (event: DragEvent) => {
    if (event.relatedTarget === null) {
      resetDrop();
      return;
    }
    if (!hasFilesInDataTransfer(event.dataTransfer)) return;
    depth = Math.max(0, depth - 1);
    if (depth === 0) {
      setActive(false);
    }
  };

  const onDrop = (event: DragEvent) => {
    resetDrop();
    const files = extractFilesFromDataTransfer(event.dataTransfer);
    if (files.length === 0) return;
    event.preventDefault();
    void attach(files);
  };

  const listeners: Array<[keyof WindowEventMap, EventListener]> = [
    ["dragenter", onDragEnter as EventListener],
    ["dragover", onDragOver as EventListener],
    ["dragleave", onDragLeave as EventListener],
    ["drop", onDrop as EventListener],
    ["dragend", resetDrop],
    ["blur", resetDrop],
  ];
  for (const [type, handler] of listeners) {
    window.addEventListener(type, handler);
  }
  return () => {
    for (const [type, handler] of listeners) {
      window.removeEventListener(type, handler);
    }
  };
}
