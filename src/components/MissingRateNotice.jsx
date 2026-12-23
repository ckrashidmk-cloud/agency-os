import React from "react";
import { Link } from "react-router-dom";
import { AlertTriangle } from "lucide-react";

/**
 * "2 invoices in AED are not included: add an exchange rate", with a link or
 * button to the records. `notices` comes from missingRateNotices(); renders nothing when empty.
 * action: { to, label } for a link, or { onClick, label } for a button.
 */
export default function MissingRateNotice({ notices, action, className = "mb-4" }) {
  if (!notices?.length) return null;
  return (
    <div role="status" className={`flex flex-wrap items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200 ${className}`}>
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
      <div className="min-w-0 flex-1">
        {notices.map((notice) => <p key={notice.currency}>{notice.text}.</p>)}
      </div>
      {action && (action.to
        ? <Link to={action.to} className="font-medium underline underline-offset-2">{action.label}</Link>
        : <button type="button" onClick={action.onClick} className="font-medium underline underline-offset-2">{action.label}</button>)}
    </div>
  );
}
