import React, { useEffect, useState } from "react";
import { confirmAction } from "@/components/ConfirmDialog";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/components/ui/use-toast";
import { NO_AUTOFILL, confirmInvitation } from "@/lib/invitationConfirm";
import { emailSettingsService } from "@/lib/emailSettingsService";

/**
 * True when the email settings say the sender domain is not verified. When the
 * check cannot be made, the invite is not held up (the server still decides).
 */
export async function senderDomainUnverified() {
  try {
    const result = await emailSettingsService.load("status");
    return result?.status?.senderDomainVerified === false;
  } catch {
    return false;
  }
}

export default function InviteStaffDialog({
  open,
  onOpenChange,
  onSave,
  defaultRole = "user",
  departments = [],
  defaultDepartment = "",
}) {
  const { toast } = useToast();
  const [form, setForm] = useState({ full_name: "", email: "", role: "user", department: "" });
  const [saving, setSaving] = useState(false);
  const set = (key, value) => setForm((current) => ({ ...current, [key]: value }));

  useEffect(() => {
    if (open) setForm({ full_name: "", email: "", role: defaultRole, department: defaultDepartment });
  }, [open, defaultRole, defaultDepartment]);

  const handleSave = async () => {
    const email = form.email.trim();
    if (!email || saving) return;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      toast({ title: "Invalid email address", description: "Enter a valid email before sending an invitation.", variant: "destructive" });
      return;
    }
    if (await senderDomainUnverified() && !(await confirmAction({
      title: "The sender domain is not verified",
      description: "The invitation may go to spam or not arrive. You can verify the domain in Settings → Integrations → Email. Send it anyway?",
      confirmLabel: "Send anyway",
    }))) return;
    const access = [form.role === "admin" ? "Admin" : "Staff", form.department].filter(Boolean).join(" · ");
    if (!(await confirmInvitation({ email, name: form.full_name, client: "the agency team", details: [`Access: ${access}`] }))) return;
    setSaving(true);
    try {
      const payload = { full_name: form.full_name.trim(), email, role: form.role, department: form.department };
      let invitation;
      try {
        invitation = await onSave(payload);
      } catch (error) {
        if (!error.confirmationRequired || !(await confirmAction({
          title: "Send this invitation anyway?",
          description: error.message,
          confirmLabel: "Send anyway",
        }))) throw error;
        invitation = await onSave({ ...payload, allow_localhost_invitation: true });
      }
      toast({ title: "Invitation sent", description: `An invitation was sent to ${invitation?.email || email}.` });
      onOpenChange(false);
    } catch (error) {
      console.error("Staff invitation failed:", error);
      toast({ title: "Could not invite staff member", description: error.message || "Please check the email and try again.", variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-sm">
        <DialogHeader><DialogTitle>Invite Staff Member</DialogTitle></DialogHeader>
        <div className="grid gap-4 py-2">
          <div className="grid gap-1.5"><Label htmlFor="invite-staff-name">Staff member name</Label><Input id="invite-staff-name" name="invite-staff-name" {...NO_AUTOFILL} value={form.full_name} onChange={(event) => set("full_name", event.target.value)} maxLength={100} placeholder="Jane Smith" /></div>
          <div className="grid gap-1.5"><Label htmlFor="invite-staff-email">Email *</Label><Input id="invite-staff-email" name="invite-staff-email" type="email" {...NO_AUTOFILL} value={form.email} onChange={(event) => set("email", event.target.value)} placeholder="jane@agency.com" /></div>
          <div className="grid gap-1.5"><Label>Access Role</Label>
            <Select value={form.role} onValueChange={(value) => set("role", value)}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="user">Staff</SelectItem>
                <SelectItem value="admin">Admin</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="grid gap-1.5"><Label>Department</Label>
            <Select value={form.department || "__none__"} onValueChange={(value) => set("department", value === "__none__" ? "" : value)}>
              <SelectTrigger><SelectValue placeholder="Choose a department" /></SelectTrigger>
              <SelectContent><SelectItem value="__none__">No department</SelectItem>{departments.map((department) => <SelectItem key={department} value={department}>{department}</SelectItem>)}</SelectContent>
            </Select>
          </div>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={saving}>Cancel</Button>
          <Button onClick={handleSave} disabled={!form.email.trim() || saving}>{saving ? "Sending…" : "Send Invitation"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
