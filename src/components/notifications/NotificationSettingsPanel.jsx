import React, { useEffect, useState } from "react";
import { Switch } from "@/components/ui/switch";
import { notificationService, typesForRole } from "@/lib/notifications";

/**
 * Each type of notification for this person's role, on or off. Only in the app:
 * no emails or phone push. Saved as soon as a switch changes.
 */
export default function NotificationSettingsPanel({ user }) {
  const [off, setOff] = useState(null);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState("");
  const types = typesForRole(user?.role);

  useEffect(() => {
    if (!user?.id) return undefined;
    let active = true;
    notificationService.loadOffKinds(user.id)
      .then((kinds) => { if (active) setOff(kinds); })
      .catch((loadError) => { if (active) { setOff([]); setError(loadError.message || "Could not load your notification settings."); } });
    return () => { active = false; };
  }, [user?.id]);

  const toggle = async (kind, on) => {
    const before = off;
    const next = on ? off.filter((item) => item !== kind) : [...new Set([...off, kind])];
    setOff(next);
    setError("");
    setSaved("");
    try {
      await notificationService.saveOffKinds(user.id, next);
      setSaved("Saved.");
    } catch (saveError) {
      setOff(before);
      setError(saveError.message || "Could not save. Please try again.");
    }
  };

  return (
    <section aria-labelledby="notification-settings-title" className="grid gap-3 rounded-xl border bg-card p-4">
      <div>
        <h2 id="notification-settings-title" className="font-semibold">Notifications</h2>
        <p className="text-sm text-muted-foreground">Choose what shows in the bell. These are only shown in the app: no emails or phone alerts.</p>
      </div>
      {off === null ? <p className="text-sm text-muted-foreground" role="status">Loading…</p> : (
        <ul className="grid gap-1">
          {types.map((type) => {
            const id = `notify-${type.kind}`;
            return (
              <li key={type.kind} className="flex min-h-11 items-center justify-between gap-3">
                <label htmlFor={id} className="text-sm">{type.label}</label>
                <Switch id={id} checked={!off.includes(type.kind)} onCheckedChange={(on) => toggle(type.kind, on)} />
              </li>
            );
          })}
        </ul>
      )}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {saved && !error && <p role="status" className="text-xs text-muted-foreground">{saved}</p>}
    </section>
  );
}
