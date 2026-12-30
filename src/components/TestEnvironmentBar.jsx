import React, { useLayoutEffect } from "react";
import { isLiveProject, projectRef } from "@/lib/environment";

/**
 * A red bar on every page whenever the app is not connected to the live project:
 * the test copy, a preview, or a local build without a database. Never shown on live.
 */
export default function TestEnvironmentBar({ url = import.meta.env.VITE_SUPABASE_URL }) {
  const test = !isLiveProject(url);
  useLayoutEffect(() => {
    if (!test) return undefined;
    // index.css makes room for the bar, so it never covers a page's header.
    document.documentElement.dataset.environment = "test";
    return () => { delete document.documentElement.dataset.environment; };
  }, [test]);
  if (!test) return null;
  const ref = projectRef(url);
  return (
    <div
      role="note"
      aria-label="Test copy"
      className="fixed inset-x-0 top-0 z-[110] flex h-7 items-center justify-center gap-2 bg-red-600 px-3 text-xs font-semibold tracking-wide text-white"
    >
      <span className="rounded bg-white px-1.5 py-0.5 text-[10px] font-bold text-red-700">TEST</span>
      <span className="truncate">Test copy — sample data only, not the live app{ref ? ` (project ${ref})` : " (no database connected)"}</span>
    </div>
  );
}
