import { useCallback, useEffect, useRef, useState } from "react";
import { copyTextToClipboard } from "./artifact-helpers";

const COPIED_MS = 1600;

/** Copies text and reports `copied` for a brief confirmation window. */
export function useCopyFeedback(text: string): { copied: boolean; copy: () => void } {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => () => clearTimeout(timer.current), []);

  const copy = useCallback(() => {
    void copyTextToClipboard(text).then((ok) => {
      if (!ok) return;
      setCopied(true);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), COPIED_MS);
    });
  }, [text]);

  return { copied, copy };
}
