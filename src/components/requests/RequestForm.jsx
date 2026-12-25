import { useId } from "react";
import { Paperclip, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import VoiceRecorder from "@/components/requests/VoiceRecorder";
import { FILE_ACCEPT, MAX_FILES } from "@/lib/requestLinks";

export const EMPTY_REQUEST = { message: "", files: [], voice: null, neededBy: "" };

const size = (bytes) => (bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);

/**
 * The simple request form, the same on the link page, in the portal and for
 * pasted WhatsApp messages: what you need, files, a voice note and a date.
 * `before` goes above it (a client picker); `children` under it (the portal's "More
 * details"); `actions` replace the Send button.
 */
export default function RequestForm({
  value, onChange, onSubmit, busy = false, error = "", submitLabel = "Send",
  messageLabel = "What do you need?", messagePlaceholder = "For example: a Diwali poster for Instagram, with our offer and phone number.",
  showNeededBy = true, before, children, actions, autoFocus = false,
}) {
  const id = useId();
  const set = (patch) => onChange({ ...value, ...patch });
  const addFiles = (list) => set({ files: [...value.files, ...Array.from(list || [])].slice(0, MAX_FILES + 1) });

  return (
    <form
      className="space-y-4"
      onSubmit={(event) => { event.preventDefault(); if (!busy) onSubmit(); }}
      aria-busy={busy}
    >
      {before}
      <div className="space-y-2">
        <Label htmlFor={`${id}-message`} className="text-base">{messageLabel}</Label>
        <Textarea
          id={`${id}-message`}
          value={value.message}
          onChange={(event) => set({ message: event.target.value })}
          rows={5}
          maxLength={10000}
          placeholder={messagePlaceholder}
          className="text-base"
          autoFocus={autoFocus}
        />
      </div>

      <div className="space-y-2">
        <label htmlFor={`${id}-files`} className="flex min-h-12 cursor-pointer items-center justify-center gap-2 rounded-lg border border-dashed px-4 py-3 text-sm font-medium hover:bg-muted focus-within:ring-2 focus-within:ring-ring">
          <Paperclip className="h-4 w-4" aria-hidden="true" />
          Add photos or files
          <input
            id={`${id}-files`}
            type="file"
            multiple
            accept={FILE_ACCEPT}
            className="sr-only"
            onChange={(event) => { addFiles(event.target.files); event.target.value = ""; }}
            disabled={busy}
          />
        </label>
        <p className="text-xs text-muted-foreground">Photos, PDFs, documents, audio or video. Up to {MAX_FILES} files, 20 MB each.</p>
        {value.files.length > 0 && (
          <ul className="space-y-1" aria-label="Files to send">
            {value.files.map((file, index) => (
              <li key={`${file.name}-${index}`} className="flex items-center justify-between gap-2 rounded-md bg-muted/60 px-3 py-1 text-sm">
                <span className="min-w-0 truncate">{file.name} <span className="text-muted-foreground">· {size(file.size)}</span></span>
                <Button type="button" variant="ghost" size="icon" className="h-11 w-11 shrink-0" aria-label={`Remove ${file.name}`} onClick={() => set({ files: value.files.filter((_, at) => at !== index) })} disabled={busy}>
                  <X className="h-4 w-4" aria-hidden="true" />
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>

      <VoiceRecorder value={value.voice} onChange={(voice) => set({ voice })} disabled={busy} />

      {showNeededBy && (
        <div className="space-y-2">
          <Label htmlFor={`${id}-date`}>Needed by (optional)</Label>
          <Input id={`${id}-date`} type="date" className="h-12" value={value.neededBy} onChange={(event) => set({ neededBy: event.target.value })} />
        </div>
      )}

      {children}

      {error && <p className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive" role="alert">{error}</p>}

      {actions || (
        <Button type="submit" className="h-14 w-full text-base" disabled={busy}>{busy ? "Sending…" : submitLabel}</Button>
      )}
    </form>
  );
}
