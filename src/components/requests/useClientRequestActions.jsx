import { useCallback, useEffect, useState } from "react";
import { ClipboardPaste, Link2, Link2Off, MessageCircle, RefreshCw } from "lucide-react";
import { useToast } from "@/components/ui/use-toast";
import { confirmAction } from "@/components/ConfirmDialog";
import PasteFromWhatsAppDialog from "@/components/requests/PasteFromWhatsAppDialog";
import { useMigrationReady } from "@/hooks/useMigrationReady";
import { REQUEST_LINKS_MIGRATION, requestLinkAdmin, requestLinkUrl, requestLinkWhatsappUrl } from "@/lib/requestLinks";

async function copy(text) {
  await navigator.clipboard.writeText(text);
}

/**
 * The client menu's request actions. Everyone who sees the client: Paste from
 * WhatsApp. Admins, after the database update: the quick request link.
 */
export function useClientRequestActions({ isAdmin, userId, clients, agencyName }) {
  const { toast } = useToast();
  const ready = useMigrationReady(isAdmin && userId ? { id: userId, role: "admin" } : null, REQUEST_LINKS_MIGRATION).state === "ready";
  const [states, setStates] = useState({});
  const [pasteFor, setPasteFor] = useState(null);

  const loadStates = useCallback(() => {
    if (!isAdmin || !ready) return;
    requestLinkAdmin.states().then(setStates).catch((error) => console.warn("Request links could not be loaded:", error?.message || error));
  }, [isAdmin, ready]);
  useEffect(() => { loadStates(); }, [loadStates]);

  const fail = (title, error) => toast({ title, description: error?.message || "Please try again.", variant: "destructive" });

  const copyLink = async (client) => {
    try {
      const link = await requestLinkAdmin.get(client.id);
      setStates((current) => ({ ...current, [client.id]: link.enabled }));
      if (!link.enabled) {
        toast({ title: "This link is turned off", description: "Turn it on first, or make a new link." });
        return;
      }
      await copy(requestLinkUrl(link.code));
      toast({ title: "Request link copied", description: `Send it to ${client.company_name}. It can only send us requests.` });
    } catch (error) {
      fail("Could not copy the link", error);
    }
  };

  const sendOnWhatsapp = async (client) => {
    // Opened now, while the click still counts, so it is not blocked as a pop-up.
    const tab = window.open("", "_blank");
    if (tab) tab.opener = null;
    try {
      const link = await requestLinkAdmin.get(client.id);
      setStates((current) => ({ ...current, [client.id]: link.enabled }));
      if (!link.enabled) {
        tab?.close();
        toast({ title: "This link is turned off", description: "Turn it on first, or make a new link." });
        return;
      }
      const url = requestLinkWhatsappUrl(client, requestLinkUrl(link.code), agencyName);
      if (tab) tab.location.replace(url);
      else {
        await copy(requestLinkUrl(link.code)).catch(() => {});
        toast({ title: "Pop-ups are blocked", description: "Allow pop-ups to open WhatsApp. The link is copied, so you can paste it instead." });
      }
    } catch (error) {
      tab?.close();
      fail("Could not open WhatsApp", error);
    }
  };

  const makeNew = async (client) => {
    const ok = await confirmAction({
      title: `Make a new request link for ${client.company_name}?`,
      description: "The old link stops working at once. Anyone who opens it will see that it isn't working. The new link is copied for you to send.",
      confirmLabel: "Make new link",
    });
    if (!ok) return;
    try {
      const code = await requestLinkAdmin.makeNew(client.id);
      setStates((current) => ({ ...current, [client.id]: true }));
      await copy(requestLinkUrl(code)).catch(() => {});
      toast({ title: "New link made and copied", description: "The old link no longer works." });
    } catch (error) {
      fail("Could not make a new link", error);
    }
  };

  const setEnabled = async (client, on) => {
    if (!on) {
      const ok = await confirmAction({
        title: `Turn off ${client.company_name}'s request link?`,
        description: "Anyone who opens it will see that it isn't working. You can turn it on again later, with the same link.",
        confirmLabel: "Turn off link",
        destructive: true,
      });
      if (!ok) return;
    }
    try {
      await requestLinkAdmin.setEnabled(client.id, on);
      setStates((current) => ({ ...current, [client.id]: on }));
      toast({ title: on ? "Request link turned on" : "Request link turned off" });
    } catch (error) {
      fail(on ? "Could not turn on the link" : "Could not turn off the link", error);
    }
  };

  const itemsFor = (client) => {
    const made = client.id in states;
    const off = made && states[client.id] === false;
    return [
      { label: "Paste from WhatsApp", onSelect: () => setPasteFor(client), icon: ClipboardPaste, separatorBefore: true },
      ...(isAdmin && ready ? [
        !off && { label: "Copy request link", onSelect: () => copyLink(client), icon: Link2 },
        !off && { label: "Send on WhatsApp", onSelect: () => sendOnWhatsapp(client), icon: MessageCircle },
        { label: "Make new link", onSelect: () => makeNew(client), icon: RefreshCw },
        made && (off
          ? { label: "Turn on link", onSelect: () => setEnabled(client, true), icon: Link2 }
          : { label: "Turn off link", onSelect: () => setEnabled(client, false), icon: Link2Off }),
      ] : []),
    ];
  };

  const dialog = pasteFor ? (
    <PasteFromWhatsAppDialog
      open
      onOpenChange={(open) => { if (!open) setPasteFor(null); }}
      clients={clients}
      clientId={pasteFor.id}
    />
  ) : null;

  return { itemsFor, dialog };
}
