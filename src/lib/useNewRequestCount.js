import { useEffect, useState } from "react";
import { requireSupabase } from "@/lib/supabaseClient";

export const COUNT_EVERY_MS = 60000;

/** How many client requests are New (sent, nothing decided yet). One small count, no rows. */
export async function countNewRequests() {
  const { count, error } = await requireSupabase()
    .from("agency_records")
    .select("record_id", { count: "exact", head: true })
    .eq("entity", "JobRequest")
    .eq("payload->>status", "submitted");
  if (error) throw error;
  return count || 0;
}

/**
 * The count for the menu: checked on opening, on each page change, every minute
 * while the tab is visible, and on coming back. A failed check keeps the last count.
 */
export function useNewRequestCount(enabled, pathname) {
  const [count, setCount] = useState(0);
  useEffect(() => {
    if (!enabled) return undefined;
    let active = true;
    const check = () => {
      if (document.visibilityState === "hidden") return;
      countNewRequests().then((value) => { if (active) setCount(value); }, () => {});
    };
    check();
    const timer = window.setInterval(check, COUNT_EVERY_MS);
    document.addEventListener("visibilitychange", check);
    return () => { active = false; window.clearInterval(timer); document.removeEventListener("visibilitychange", check); };
  }, [enabled, pathname]);
  return enabled ? count : 0;
}
