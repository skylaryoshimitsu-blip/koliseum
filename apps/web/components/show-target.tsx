"use client";

/** Scrolls to the item an alert is about and marks it for a moment. It may only appear once the page has read it. */

import { useEffect } from "react";

const WAIT_MS = 15_000;

export function ShowTarget() {
  useEffect(() => {
    const { hash } = window.location;
    if (!hash.startsWith("#at-")) return;
    const show = () => {
      const item = document.getElementById(hash.slice(1));
      if (!item) return false;
      item.scrollIntoView({ block: item.offsetHeight > window.innerHeight * 0.7 ? "start" : "center" });
      item.dataset["shown"] = "";
      return true;
    };
    if (show()) return;
    const watching = new MutationObserver(() => { if (show()) stop(); });
    const timer = setTimeout(() => stop(), WAIT_MS);
    const stop = () => { watching.disconnect(); clearTimeout(timer); };
    watching.observe(document.body, { childList: true, subtree: true });
    return stop;
  }, []);
  return null;
}
