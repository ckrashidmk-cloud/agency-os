import { useEffect, useRef } from "react";

/**
 * Fill a form when its dialog opens, or when a different record is chosen while
 * it is open. Never again while the same record stays open: a reloaded list, a
 * new copy of the same record or a background account check must not wipe what
 * was typed.
 *
 * @param {boolean} open       Is the dialog open?
 * @param {unknown} recordKey  What the form is for: the record's id, or "" for a new one.
 *                             Pass several parts as an array (["new", clientId]).
 * @param {() => void} fill    Sets the form. It sees the latest props.
 */
export function useFillOnOpen(open, recordKey, fill) {
  const fillRef = useRef(fill);
  fillRef.current = fill;
  const filledFor = useRef(null);
  const key = JSON.stringify(recordKey ?? "");

  useEffect(() => {
    if (!open) {
      filledFor.current = null;
      return;
    }
    if (filledFor.current === key) return;
    filledFor.current = key;
    fillRef.current();
  }, [open, key]);
}
