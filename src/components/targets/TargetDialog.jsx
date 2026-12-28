import React, { useState } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { db } from "@/lib/dataClient";
import { currencyLabel, monthISO } from "@/lib/format";
import { readTarget } from "@/lib/recordFields";
import { useFillOnOpen } from "@/hooks/useFillOnOpen";
import { confirmAction } from "@/components/ConfirmDialog";

const MONTH_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;

function thisMonth() {
  return monthISO();
}

/** Above this many tasks a month, the target is confirmed before saving. */
export const TASK_TARGET_CHECK = 500;

export default function TargetDialog({ open, onOpenChange, onSaved, users = [], currentMonth, editTarget, defaultType = "user" }) {
  const targetType = editTarget ? readTarget(editTarget).target_type : defaultType;
  const isCompany = targetType === "company";
  const [form, setForm] = useState({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));

  // Filled when it opens or another target is chosen, never while typing.
  useFillOnOpen(open, [editTarget?.id || "", editTarget ? "" : currentMonth || ""], () => {
    setError("");
    const t = editTarget ? readTarget(editTarget) : null;
    setForm({
      user_id: t?.user_id || "",
      month: t?.month || currentMonth || thisMonth(),
      target_tasks: t ? String(t.target_tasks) : "",
      target_revenue: t ? String(t.target_revenue) : "",
      milestone_80_reward: t ? String(t.milestone_80_reward) : "",
      milestone_100_reward: t ? String(t.milestone_100_reward) : "",
      milestone_120_reward: t ? String(t.milestone_120_reward) : "",
    });
  });

  const value = (key) => form[key] ?? "";
  const canSave = !saving && MONTH_PATTERN.test(value("month"))
    && (isCompany ? value("target_revenue") !== "" : value("user_id") && value("target_tasks") !== "");

  const handleSave = async () => {
    if (!canSave) return;
    const numberKeys = isCompany
      ? ["target_revenue"]
      : ["target_tasks", "milestone_80_reward", "milestone_100_reward", "milestone_120_reward"];
    const numbers = {};
    for (const key of numberKeys) {
      const n = value(key) === "" ? 0 : Number(value(key));
      if (!Number.isFinite(n) || n < 0) {
        setError("Targets and rewards must be numbers of 0 or more.");
        return;
      }
      numbers[key] = n;
    }
    // A slip of the keyboard (5000 instead of 50) is easy to miss: ask first.
    if (!isCompany && numbers.target_tasks > TASK_TARGET_CHECK && !(await confirmAction({
      title: `${numbers.target_tasks.toLocaleString("en-IN")} tasks a month?`,
      description: `That is more than ${TASK_TARGET_CHECK} tasks a month. Is this target right?`,
      confirmLabel: "Yes, save it",
      cancelLabel: "Change it",
    }))) return;
    const data = isCompany
      ? { target_type: "company", month: value("month"), user_id: null, ...numbers }
      : { target_type: "user", month: value("month"), user_id: value("user_id"), ...numbers };
    setSaving(true);
    setError("");
    try {
      const saved = editTarget?.id
        ? await db.entities.IncentiveTarget.update(editTarget.id, data, { base: editTarget })
        : await db.entities.IncentiveTarget.create(data);
      onOpenChange(false);
      await onSaved?.(saved);
    } catch (err) {
      console.error("Target save failed:", err);
      setError(err?.message || "The target could not be saved. Please try again.");
    } finally {
      setSaving(false);
    }
  };

  const currency = currencyLabel();
  const title = isCompany
    ? (editTarget ? "Edit Company Target" : "Set Company Target")
    : (editTarget ? "Edit Staff Target" : "Set Staff Target");

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!saving) onOpenChange(next); }}>
      <DialogContent className="max-w-lg">
        <DialogHeader><DialogTitle>{title}</DialogTitle></DialogHeader>
        <form id="target-form" className="grid gap-4 py-2" onSubmit={(e) => { e.preventDefault(); handleSave(); }}>
          <div className="grid gap-3 sm:grid-cols-2">
            {!isCompany && (
              <div className="grid gap-1.5">
                <Label htmlFor="target-user">Staff Member *</Label>
                <Select value={value("user_id")} onValueChange={(v) => set("user_id", v)}>
                  <SelectTrigger id="target-user" aria-label="Staff Member"><SelectValue placeholder="Select staff…" /></SelectTrigger>
                  <SelectContent>{users.map((u) => <SelectItem key={u.id} value={u.id}>{u.full_name || u.email}</SelectItem>)}</SelectContent>
                </Select>
              </div>
            )}
            <div className="grid gap-1.5">
              <Label htmlFor="target-month">Month *</Label>
              <Input id="target-month" type="month" value={value("month")} onChange={(e) => set("month", e.target.value)} placeholder="2026-12" />
            </div>
          </div>

          {isCompany ? (
            <div className="grid gap-1.5">
              <Label htmlFor="target-revenue">Revenue Target ({currency}) *</Label>
              <Input id="target-revenue" type="number" min="0" step="any" value={value("target_revenue")} onChange={(e) => set("target_revenue", e.target.value)} />
            </div>
          ) : (
            <>
              <div className="grid gap-1.5">
                <Label htmlFor="target-tasks">Task Target (tasks completed) *</Label>
                <Input id="target-tasks" type="number" min="0" step="1" value={value("target_tasks")} onChange={(e) => set("target_tasks", e.target.value)} />
              </div>
              <p className="text-xs text-muted-foreground">Reward paid at 80% / 100% / 120% of the task target</p>
              <div className="grid gap-3 sm:grid-cols-3">
                {[80, 100, 120].map((pct) => (
                  <div key={pct} className="grid gap-1.5">
                    <Label htmlFor={`target-reward-${pct}`}>{pct}% Reward ({currency})</Label>
                    <Input id={`target-reward-${pct}`} type="number" min="0" step="any" value={value(`milestone_${pct}_reward`)} onChange={(e) => set(`milestone_${pct}_reward`, e.target.value)} />
                  </div>
                ))}
              </div>
            </>
          )}
          {error && <p role="alert" className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">{error}</p>}
        </form>
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)} disabled={saving}>Cancel</Button>
          <Button type="submit" form="target-form" disabled={!canSave}>
            {saving ? "Saving…" : editTarget ? "Save Changes" : "Create Target"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
