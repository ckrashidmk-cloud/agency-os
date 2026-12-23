import React from "react";
import { cn } from "@/lib/utils";

/**
 * A row of summary boxes. On phones it stays one row and scrolls sideways
 * (the page itself never does); from the `sm` breakpoint it is a grid, with the
 * columns given in `className`, for example "sm:grid-cols-2 lg:grid-cols-4".
 *
 * Pass `focusable` when the boxes are not buttons, so keyboard users can still
 * scroll the row.
 */
export default function SummaryRow({ label, className, focusable = false, children }) {
  return (
    <section
      aria-label={label}
      tabIndex={focusable ? 0 : undefined}
      className={cn(
        "flex snap-x gap-3 overflow-x-auto pb-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        "[&>*]:w-36 [&>*]:shrink-0 [&>*]:snap-start",
        "sm:grid sm:gap-4 sm:overflow-visible sm:pb-0 sm:[&>*]:w-auto",
        className,
      )}
    >
      {children}
    </section>
  );
}
