"use client";

/** How a chat looks again at what is saved: the page's own refresh, or the floating chat's. */

import { useRouter } from "next/navigation";
import { createContext, useContext } from "react";

const Context = createContext<(() => void) | null>(null);
export const RefreshProvider = Context.Provider;

export function useRefresh(): () => void {
  const router = useRouter();
  return useContext(Context) ?? router.refresh;
}
