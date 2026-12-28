"use client";

/** How a chat looks again at what is saved: the page's own refresh, or the floating chat's. */

import { useRouter } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useRef, useTransition } from "react";

const Context = createContext<(() => void | Promise<void>) | null>(null);
export const RefreshProvider = Context.Provider;

export function useRefresh(): () => void | Promise<void> {
  const router = useRouter();
  return useContext(Context) ?? router.refresh;
}

/** The least time between one look and the next. */
const GAP_MS = 1_000;
/** A look that has not come back by now is given up on. */
const LOST_MS = 60_000;

/**
 * Looks again, one look at a time. Asked while one is under way, it looks once
 * more after it, or with `skip` not at all. Looks that pile up slow the database
 * down, which makes every one of them slower.
 */
export function useSteadyRefresh(): (skip?: "skip") => void {
  const refresh = useRefresh();
  const [looking, start] = useTransition();
  const since = useRef(0);
  const again = useRef(false);

  const look = useCallback((skip?: "skip") => {
    if (Date.now() - since.current < LOST_MS) {
      if (!skip) again.current = true;
      return;
    }
    since.current = Date.now();
    start(async () => { await refresh(); });
  }, [refresh]);

  useEffect(() => {
    if (looking || !since.current) return;
    const timer = setTimeout(() => {
      since.current = 0;
      if (again.current) { again.current = false; look(); }
    }, GAP_MS);
    return () => clearTimeout(timer);
  }, [looking, look]);

  return look;
}
