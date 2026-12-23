import React, { useContext, useEffect, useRef } from "react";
import { UNSAFE_NavigationContext } from "react-router-dom";
import { AlertCircle, Loader2, Save } from "lucide-react";
import { Button } from "@/components/ui/button";
import { confirmAction } from "@/components/ConfirmDialog";

/**
 * The one save bar for a settings form. It appears only after a change, and stays
 * at the bottom of the screen while scrolling. A failed save keeps the form as typed
 * and shows the error here.
 */
export default function UnsavedChangesBar({ dirty, saving = false, error = "", onSave, onDiscard }) {
  if (!dirty) return null;
  return (
    <div
      role="region"
      aria-label="Unsaved changes"
      className="sticky bottom-0 z-30 mt-6 rounded-t-xl border border-b-0 bg-card/95 px-4 py-3 shadow-[0_-4px_16px_rgba(0,0,0,0.08)] backdrop-blur max-md:pr-20 max-md:pb-[calc(0.75rem+env(safe-area-inset-bottom))]"
    >
      {error && (
        <p className="mb-3 flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive/5 p-2 text-sm text-destructive" role="alert">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />{error}
        </p>
      )}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm font-medium" role="status">You have unsaved changes</p>
        <div className="flex gap-2">
          <Button type="button" variant="outline" onClick={onDiscard} disabled={saving}>Discard</Button>
          <Button type="button" onClick={onSave} disabled={saving} className="gap-2">
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
            {saving ? "Saving…" : "Save"}
          </Button>
        </div>
      </div>
    </div>
  );
}

// Every form with unsaved changes registers here, and the router's navigator is
// wrapped once, so several forms on one page ask only one question.
const guards = new Set();
const wrapped = new WeakSet();

const LEAVE_QUESTION = {
  title: "Leave without saving?",
  description: "Your unsaved changes on this page will be lost.",
  confirmLabel: "Leave without saving",
  cancelLabel: "Stay on this page",
  destructive: true,
};

function pathOf(to) {
  if (typeof to === "string") return to;
  return to?.pathname || "";
}

function wrapNavigator(navigator) {
  if (wrapped.has(navigator)) return;
  wrapped.add(navigator);
  for (const method of ["push", "replace"]) {
    const original = navigator[method].bind(navigator);
    navigator[method] = (to, ...rest) => {
      const blocking = [...guards].filter((guard) => guard.when() && !guard.allow?.(pathOf(to)));
      if (!blocking.length) return original(to, ...rest);
      confirmAction(LEAVE_QUESTION).then((leave) => {
        if (!leave) return;
        blocking.forEach((guard) => guard.onLeave?.());
        original(to, ...rest);
      });
    };
  }
}

/**
 * Ask before leaving while `when` is true: for links and buttons inside the app, and
 * the browser's own question when closing or reloading the tab.
 * @param {boolean} when
 * @param {{ allow?: (path: string) => boolean, onLeave?: () => void }} [options]
 *   allow: addresses that keep the form (no question). onLeave: runs after "Leave without saving".
 */
export function useLeaveGuard(when, options = {}) {
  const { navigator } = useContext(UNSAFE_NavigationContext);
  const latest = useRef({ when, ...options });
  latest.current = { when, ...options };

  useEffect(() => {
    if (navigator?.push) wrapNavigator(navigator);
    const guard = {
      when: () => latest.current.when,
      allow: (path) => latest.current.allow?.(path) || false,
      onLeave: () => latest.current.onLeave?.(),
    };
    guards.add(guard);
    return () => guards.delete(guard);
  }, [navigator]);

  useEffect(() => {
    if (!when) return undefined;
    const onBeforeUnload = (event) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [when]);
}
