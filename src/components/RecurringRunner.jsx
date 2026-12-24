import { useEffect } from "react";
import { useToast } from "@/components/ui/use-toast";
import { checkSchemaOnce, migrationRan } from "@/lib/schemaCheck";
import { RECURRING_MIGRATION, runRecurring } from "@/lib/recurring";

// One run per browser session (page load), in the background.
let started = false;
export const resetRecurringRunner = () => { started = false; };

/**
 * Makes the recurring drafts that are due, for admins, once per session, after
 * the page has shown. Never delays sign-in or a page; failures are only logged.
 */
export default function RecurringRunner({ userId, enabled }) {
  const { toast } = useToast();
  useEffect(() => {
    if (!enabled || !userId || started) return undefined;
    started = true;
    const timer = setTimeout(async () => {
      try {
        const check = await checkSchemaOnce(userId);
        if (migrationRan(check, RECURRING_MIGRATION) !== true) return;
        const { made, review, failed } = await runRecurring();
        failed.forEach(({ schedule, error }) => console.warn(`Recurring invoice "${schedule?.name}" could not make its draft:`, error?.message || error));
        if (made.length || review.length) {
          toast({
            title: made.length ? `${made.length} recurring draft${made.length === 1 ? "" : "s"} ready` : "Recurring invoices need you",
            description: [made.length ? "Check them in Invoices before sending." : "", review.length ? `${review.length} schedule${review.length === 1 ? " has" : "s have"} missed periods to choose from.` : ""].filter(Boolean).join(" "),
          });
        }
      } catch (error) {
        console.warn("Recurring invoices could not run:", error?.message || error);
      }
    }, 1500);
    return () => clearTimeout(timer);
  }, [enabled, userId, toast]);
  return null;
}
