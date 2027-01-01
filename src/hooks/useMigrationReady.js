import { useCallback, useEffect, useState } from "react";
import { checkSchemaOnce, migrationRan } from "@/lib/schemaCheck";

const skip = async () => {};

/**
 * Whether a migration has been run, from the startup database check.
 * Only admins may run the check (agency_missing_schema), so it runs for admins only:
 * for anyone else it is not called at all and the answer is "ready". Their page opens
 * normally, and a save that fails shows its own error.
 * @param {{ id: string, role: string } | null} user the signed-in person (null: not yet known)
 * @returns {{ state: "checking" | "ready" | "missing" | "unknown", recheck: () => Promise<void> }}
 *   "unknown": the check could not run (network); treat as not ready.
 */
export function useMigrationReady(user, migration) {
  const userId = user?.id || null;
  const admin = user?.role === "admin";
  const [state, setState] = useState("checking");
  const apply = useCallback((result) => {
    const ran = migrationRan(result, migration);
    setState(ran === null ? "unknown" : ran ? "ready" : "missing");
  }, [migration]);

  useEffect(() => {
    if (!userId || !admin) return undefined;
    let active = true;
    checkSchemaOnce(userId).then((result) => { if (active) apply(result); });
    return () => { active = false; };
  }, [userId, admin, apply]);

  const recheck = useCallback(async () => {
    setState("checking");
    apply(await checkSchemaOnce(userId, { force: true }));
  }, [userId, apply]);

  if (userId && !admin) return { state: "ready", recheck: skip };
  return { state, recheck };
}
