import { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { CheckCircle2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import RequestForm, { EMPTY_REQUEST } from "@/components/requests/RequestForm";
import { NOT_WORKING, fileProblem, requestLinkPublic } from "@/lib/requestLinks";

/** The public quick request page: /r/<code>. No login. It can only send. */
export default function RequestLink() {
  const { code = "" } = useParams();
  const [state, setState] = useState("checking");
  const [agency, setAgency] = useState({ name: "", logo: "" });
  const [form, setForm] = useState(EMPTY_REQUEST);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    requestLinkPublic.info(code)
      .then((info) => {
        if (!active) return;
        if (!info?.valid) { setState("not_working"); return; }
        setAgency({ name: info.agency_name || "", logo: info.logo_url || "" });
        setState("ready");
      })
      .catch(() => { if (active) setState("offline"); });
    return () => { active = false; };
  }, [code]);

  useEffect(() => {
    document.title = agency.name ? `Send a request · ${agency.name}` : "Send a request";
  }, [agency.name]);

  const send = async () => {
    setError("");
    if (!form.message.trim() && !form.files.length && !form.voice) {
      setError("Write what you need, or add a file or voice note.");
      return;
    }
    const problem = fileProblem([...form.files, ...(form.voice ? [form.voice] : [])]);
    if (problem) { setError(problem); return; }
    setBusy(true);
    try {
      await requestLinkPublic.send(code, form);
      setForm(EMPTY_REQUEST);
      setState("sent");
    } catch (sendError) {
      if (sendError.message === NOT_WORKING) setState("not_working");
      else setError(sendError.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="min-h-screen bg-muted/40 px-4 py-6">
      <div className="mx-auto w-full max-w-md">
        {state !== "not_working" && (agency.logo || agency.name) && (
          <header className="mb-5 flex flex-col items-center gap-2 text-center">
            {agency.logo && <img src={agency.logo} alt="" className="h-14 max-w-[200px] object-contain" />}
            {agency.name && <p className="text-lg font-semibold">{agency.name}</p>}
          </header>
        )}
        <div className="rounded-2xl border bg-card p-5 shadow-sm">
          {state === "checking" && <p className="py-10 text-center text-muted-foreground" role="status">Loading…</p>}
          {state === "offline" && (
            <div className="space-y-4 py-6 text-center" role="alert">
              <p>We couldn't open this page. Check your connection and try again.</p>
              <Button className="h-12" onClick={() => window.location.reload()}>Try again</Button>
            </div>
          )}
          {state === "not_working" && <p className="py-10 text-center text-base" role="alert">{NOT_WORKING}</p>}
          {state === "ready" && (
            <>
              <h1 className="mb-4 text-xl font-semibold">Send us a request</h1>
              <RequestForm value={form} onChange={setForm} onSubmit={send} busy={busy} error={error} submitLabel="Send" />
            </>
          )}
          {state === "sent" && (
            <div className="space-y-4 py-6 text-center" role="status">
              <CheckCircle2 className="mx-auto h-12 w-12 text-emerald-600" aria-hidden="true" />
              <p className="text-lg font-semibold">Thank you, we received your request</p>
              <Button className="h-12 w-full" variant="outline" onClick={() => setState("ready")}>Send another</Button>
            </div>
          )}
        </div>
      </div>
    </main>
  );
}
