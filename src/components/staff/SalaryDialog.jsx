import React, { useState } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { currencyCode, currencyLabel } from "@/lib/format";
import { useFillOnOpen } from "@/hooks/useFillOnOpen";

const CURRENCIES = ["USD", "EUR", "GBP", "INR"];

export default function SalaryDialog({ open, onOpenChange, staffUser, onSave }) {
  // A staff member's own currency, else the workspace currency.
  const [form, setForm] = useState({ hourly_rate: "", monthly_salary: "", currency: currencyCode() });
  const set = (k, v) => setForm(f => ({ ...f, [k]: v }));

  // Filled when it opens or another person is chosen, never while typing.
  useFillOnOpen(open, staffUser?.id || "", () => {
    if (staffUser) setForm({ hourly_rate: staffUser.hourly_rate || "", monthly_salary: staffUser.monthly_salary || "", currency: staffUser.currency || currencyCode() });
    else setForm({ hourly_rate: "", monthly_salary: "", currency: currencyCode() });
  });

  const handleSave = () => {
    onSave({ id: staffUser?.id, hourly_rate: form.hourly_rate ? Number(form.hourly_rate) : undefined, monthly_salary: form.monthly_salary ? Number(form.monthly_salary) : undefined, currency: form.currency });
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-sm">
        <DialogHeader><DialogTitle>Set Compensation — {staffUser?.full_name || staffUser?.email}</DialogTitle></DialogHeader>
        <div className="grid gap-4 py-2">
          <div className="grid gap-1.5"><Label>Hourly Rate ({currencyLabel(form.currency)})</Label><Input type="number" value={form.hourly_rate} onChange={e => set("hourly_rate", e.target.value)} placeholder="75" /></div>
          <div className="grid gap-1.5"><Label>Monthly Salary ({currencyLabel(form.currency)})</Label><Input type="number" value={form.monthly_salary} onChange={e => set("monthly_salary", e.target.value)} placeholder="5000" /></div>
          <div className="grid gap-1.5"><Label>Currency</Label>
            <Select value={form.currency} onValueChange={v => set("currency", v)}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                {[...new Set([...CURRENCIES, form.currency])].map((code) => <SelectItem key={code} value={code}>{code}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={handleSave}>Save Compensation</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
