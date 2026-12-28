import { useEffect, useRef, useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/components/ui/use-toast";
import RequestForm, { EMPTY_REQUEST } from "@/components/requests/RequestForm";
import { createPastedRequest } from "@/lib/requestLinks";
import { useAuth } from "@/lib/AuthContext";
import { useWorkspaceSettings } from "@/lib/WorkspaceSettingsContext";

/**
 * Our team adds a request a client sent on WhatsApp. `clients` are the ones this
 * person can already see, so staff keep only the access they have.
 */
export default function PasteFromWhatsAppDialog({ open, onOpenChange, clients = [], clientId = "", onSaved }) {
  const { user } = useAuth();
  const { settings } = useWorkspaceSettings();
  const { toast } = useToast();
  const [chosen, setChosen] = useState(clientId);
  const [form, setForm] = useState(EMPTY_REQUEST);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (open) { setChosen(clientId); setError(""); }
  }, [open, clientId]);

  const active = clients.filter((client) => client.status !== "inactive" || client.id === clientId);

  // Two taps in the same instant: the second is ignored before the button turns off.
  const savingRef = useRef(false);
  const save = async () => {
    if (savingRef.current) return;
    setError("");
    const client = clients.find((item) => item.id === chosen);
    if (!client) { setError("Choose the client."); return; }
    savingRef.current = true;
    setBusy(true);
    try {
      await createPastedRequest({ client, message: form.message, neededBy: form.neededBy, files: form.files, voice: form.voice, userId: user?.id, workspaceCurrency: settings?.default_currency });
      toast({ title: "Request saved", description: `${client.company_name}: it's on Client requests.` });
      setForm(EMPTY_REQUEST);
      onOpenChange(false);
      onSaved?.();
    } catch (saveError) {
      if (saveError.saved) {
        // The request is saved: close, so saving again cannot add it twice.
        toast({ title: "Request saved, but a file failed", description: saveError.message, variant: "destructive" });
        setForm(EMPTY_REQUEST);
        onOpenChange(false);
        onSaved?.();
      } else {
        // Nothing was saved: keep what was typed.
        setError(saveError.message || "The request could not be saved. Please try again.");
      }
    } finally {
      savingRef.current = false;
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!busy) onOpenChange(next); }}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Paste from WhatsApp</DialogTitle>
          <DialogDescription>Add a client's WhatsApp message as a request. It's marked "From WhatsApp" with your name.</DialogDescription>
        </DialogHeader>
        <RequestForm
          value={form}
          onChange={setForm}
          onSubmit={save}
          busy={busy}
          error={error}
          submitLabel="Save request"
          messageLabel="Paste the message"
          messagePlaceholder="Paste the client's WhatsApp message here."
          autoFocus={Boolean(clientId)}
          before={<ClientPicker clients={active} value={chosen} onChange={setChosen} disabled={busy} />}
        />
      </DialogContent>
    </Dialog>
  );
}

function ClientPicker({ clients, value, onChange, disabled }) {
  return (
    <div className="space-y-2">
      <Label htmlFor="paste-client">Client *</Label>
      <Select value={value} onValueChange={onChange} disabled={disabled}>
        <SelectTrigger id="paste-client" className="h-12" aria-label="Client"><SelectValue placeholder="Choose the client" /></SelectTrigger>
        <SelectContent>
          {clients.map((client) => <SelectItem key={client.id} value={client.id}>{client.company_name || "Unnamed client"}</SelectItem>)}
        </SelectContent>
      </Select>
    </div>
  );
}
