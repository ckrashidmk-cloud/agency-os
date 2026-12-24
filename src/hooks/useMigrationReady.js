import { useCallback, useEffect, useState } from "react";
import { checkSchemaOnce, migrationRan } from "@/lib/schemaCheck";

/**
 * Whether a migration has been run, from the startup database check.
 * @returns {{ state: "checking" | "ready" | "missing" | "unknown", recheck: () => Promise<void> }}
 *   "unknown": the check could not run (network); treat as not ready.
 */
export function useMigrationReady(userId, migration) {
  const [state, setState] = useState("checking");
  const apply = useCallback((result) => {
    const ran = migrationRan(result, migration);
    setState(ran === null ? "unknown" : ran ? "ready" : "missing");
  }, [migration]);

  useEffect(() => {
    if (!userId) return undefined;
    let active = true;
    checkSchemaOnce(userId).then((result) => { if (active) apply(result); });
    return () => { active = false; };
  }, [userId, apply]);

  const recheck = useCallback(async () => {
    setState("checking");
    apply(await checkSchemaOnce(userId, { force: true }));
  }, [userId, apply]);

  return { state, recheck };
}
