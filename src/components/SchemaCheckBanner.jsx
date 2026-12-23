import React, { useEffect, useState } from "react";
import { Database, RotateCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { checkSchemaOnce } from "@/lib/schemaCheck";

/**
 * Admins only: checks in the background that the database has every part the app needs.
 * Renders nothing while checking, when all is present, or when the check could not run.
 */
export default function SchemaCheckBanner({ userId }) {
  const [result, setResult] = useState(null);
  const [checking, setChecking] = useState(false);

  useEffect(() => {
    if (!userId) return undefined;
    let active = true;
    checkSchemaOnce(userId).then((next) => { if (active) setResult(next); });
    return () => { active = false; };
  }, [userId]);

  const checkAgain = async () => {
    setChecking(true);
    try {
      setResult(await checkSchemaOnce(userId, { force: true }));
    } finally {
      setChecking(false);
    }
  };

  if (result?.status !== "missing") return null;
  return (
    <div
      role="alert"
      className="mb-4 flex flex-wrap items-start justify-between gap-3 rounded-lg border border-rose-300 bg-rose-50 px-4 py-3 text-sm text-rose-950 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-100"
    >
      <div className="flex min-w-0 items-start gap-2">
        <Database className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
        <div className="min-w-0">
          <p className="font-semibold">Database update needed</p>
          <p className="mt-0.5">Some features will fail until these migrations are run on the database:</p>
          <ul className="mt-1 list-disc pl-5 font-mono text-xs">
            {result.migrations.map((name) => <li key={name} className="break-all">{name}</li>)}
          </ul>
        </div>
      </div>
      <Button type="button" size="sm" variant="outline" onClick={checkAgain} disabled={checking}>
        <RotateCw className={`mr-2 h-4 w-4 ${checking ? "animate-spin" : ""}`} aria-hidden="true" />
        {checking ? "Checking…" : "Check again"}
      </Button>
    </div>
  );
}
