import React, { useEffect, useRef, useState } from "react";
import * as AlertDialog from "@radix-ui/react-alert-dialog";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/*
 * One in-app confirmation for the whole app, in place of the browser's confirm().
 *
 *   if (!(await confirmAction({ title: `Delete “${task.title}”?`, description: "…", confirmLabel: "Delete task", destructive: true }))) return;
 *
 * Mount <ConfirmDialogHost /> once (App.jsx does). Requests made while one is open wait their turn.
 */

const queue = [];
let notify = null;

/**
 * Ask the person to confirm. Resolves true for the confirm button, false for Cancel,
 * Escape or closing the dialog.
 * @param {object} options
 * @param {string} options.title  Names the item, for example `Delete “Launch post”?`
 * @param {string} [options.description]  What will happen.
 * @param {string[]} [options.details]  Extra lines, for example the invitation's name and access.
 * @param {string} [options.confirmLabel="Confirm"]  Says the action, for example "Delete task".
 * @param {string} [options.cancelLabel="Cancel"]
 * @param {boolean} [options.destructive=false]  Red confirm button, for deletes and removals.
 * @returns {Promise<boolean>}
 */
export function confirmAction(options) {
  return new Promise((resolve) => {
    queue.push({ ...options, resolve });
    notify?.();
  });
}

export function ConfirmDialogHost() {
  const [current, setCurrent] = useState(null);
  const cancelRef = useRef(null);

  useEffect(() => {
    const showNext = () => setCurrent((open) => open || queue.shift() || null);
    notify = showNext;
    showNext();
    return () => {
      if (notify === showNext) notify = null;
    };
  }, []);

  // When one closes, show the next waiting request, if any.
  useEffect(() => {
    if (!current && queue.length) setCurrent(queue.shift());
  }, [current]);

  const finish = (answer) => {
    if (!current) return;
    current.resolve(answer);
    setCurrent(null);
  };

  const {
    title = "Are you sure?",
    description,
    details = [],
    confirmLabel = "Confirm",
    cancelLabel = "Cancel",
    destructive = false,
  } = current || {};

  return (
    <AlertDialog.Root open={Boolean(current)} onOpenChange={(open) => { if (!open) finish(false); }}>
      <AlertDialog.Portal>
        <AlertDialog.Overlay className="fixed inset-0 z-50 bg-black/60 data-[state=open]:animate-in data-[state=open]:fade-in-0" />
        <AlertDialog.Content
          // Cancel gets the first focus, so Enter never confirms by accident.
          onOpenAutoFocus={(event) => { event.preventDefault(); cancelRef.current?.focus(); }}
          className="fixed left-1/2 top-1/2 z-50 grid w-[calc(100%-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 gap-4 rounded-xl border bg-background p-6 shadow-lg"
        >
          <div className="space-y-2">
            <AlertDialog.Title className="font-heading text-lg font-semibold break-words">{title}</AlertDialog.Title>
            <AlertDialog.Description asChild>
              <div className="space-y-1 text-sm text-muted-foreground">
                {description && <p className="whitespace-pre-line">{description}</p>}
                {details.filter(Boolean).map((line) => <p key={line} className="break-words">{line}</p>)}
              </div>
            </AlertDialog.Description>
          </div>
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <AlertDialog.Cancel ref={cancelRef} className={cn(buttonVariants({ variant: "outline" }))}>
              {cancelLabel}
            </AlertDialog.Cancel>
            <AlertDialog.Action
              onClick={(event) => { event.preventDefault(); finish(true); }}
              className={cn(buttonVariants({ variant: destructive ? "destructive" : "default" }))}
            >
              {confirmLabel}
            </AlertDialog.Action>
          </div>
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}
