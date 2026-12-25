"use client";

/**
 * Which side columns are folded away, on a computer. Kept in a cookie so the
 * server draws the page the way it was left, without a jump.
 */

import { createContext, useContext, useState } from "react";
import { FOLDS_COOKIE, type Folds } from "@/lib/folds.ts";

const Context = createContext<{ folds: Folds; fold: (which: keyof Folds, away: boolean) => void }>({
  folds: { menu: false, chats: false }, fold: () => {},
});

export function FoldsProvider({ initial, children }: { initial: Folds; children: React.ReactNode }) {
  const [folds, setFolds] = useState(initial);
  const fold = (which: keyof Folds, away: boolean) => {
    const next = { ...folds, [which]: away };
    setFolds(next);
    const value = Object.entries(next).flatMap(([k, v]) => (v ? [k] : [])).join(".");
    document.cookie = `${FOLDS_COOKIE}=${value}; path=/; max-age=31536000; samesite=lax`;
  };
  return <Context value={{ folds, fold }}>{children}</Context>;
}

export const useFolds = () => useContext(Context);

export function FoldIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
      <rect x="3" y="4" width="18" height="16" rx="3" /><path d="M9 4v16" />
    </svg>
  );
}
