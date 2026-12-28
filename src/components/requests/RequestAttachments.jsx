import { useState } from "react";
import { Download, FileText, Mic, Play } from "lucide-react";
import { Button } from "@/components/ui/button";
import { signedRequestFileUrl } from "@/lib/requestLinks";

const isAudio = (file) => file.voice_note || String(file.content_type || "").startsWith("audio/");

function VoiceNote({ file }) {
  const [url, setUrl] = useState("");
  const [problem, setProblem] = useState("");
  const load = async () => {
    setProblem("");
    try {
      setUrl(await signedRequestFileUrl(file.key));
    } catch {
      setProblem("The voice note could not be opened. Please try again.");
    }
  };
  const webm = /webm|ogg/.test(String(file.content_type || ""));
  return (
    <li className="space-y-1 rounded-md border p-2">
      <p className="flex items-center gap-1 text-sm font-medium"><Mic className="h-4 w-4" aria-hidden="true" />{file.voice_note ? "Voice note" : file.name}</p>
      {url ? (
        <div className="flex flex-wrap items-center gap-2">
          <audio controls autoPlay src={url} className="h-11 max-w-full flex-1" aria-label={`Voice note: ${file.name}`} />
          <a href={url} download={file.name} className="inline-flex h-11 items-center gap-1 rounded-md border px-3 text-sm hover:bg-muted"><Download className="h-4 w-4" aria-hidden="true" />Download</a>
        </div>
      ) : (
        <Button type="button" variant="outline" className="h-11" onClick={load}><Play className="mr-2 h-4 w-4" aria-hidden="true" />Play voice note</Button>
      )}
      {webm && <p className="text-xs text-muted-foreground">Recorded on Android or Firefox. If it doesn't play on an older iPhone, use Download.</p>}
      {problem && <p className="text-xs text-destructive" role="alert">{problem}</p>}
    </li>
  );
}

/** A request's files for our team: signed links that expire, and a player for voice notes. */
export default function RequestAttachments({ files = [] }) {
  const [problem, setProblem] = useState("");
  if (!files.length) return null;
  const open = async (file) => {
    setProblem("");
    const tab = window.open("", "_blank");
    if (tab) tab.opener = null;
    try {
      const url = await signedRequestFileUrl(file.key);
      if (tab) tab.location.replace(url);
      else setProblem("Allow pop-ups to open files.");
    } catch {
      tab?.close();
      setProblem(`"${file.name}" could not be opened. Please try again.`);
    }
  };
  return (
    <div className="mt-3 space-y-2">
      <ul className="space-y-2" aria-label="Request files">
        {files.filter(isAudio).map((file) => <VoiceNote key={file.key} file={file} />)}
        {files.filter((file) => !isAudio(file)).map((file) => (
          <li key={file.key}>
            <Button type="button" variant="ghost" className="h-11 max-w-full justify-start px-2 text-left" onClick={() => open(file)}>
              <FileText className="mr-2 h-4 w-4 shrink-0" aria-hidden="true" /><span className="truncate">{file.name}</span>
            </Button>
          </li>
        ))}
      </ul>
      {problem && <p className="text-xs text-destructive" role="alert">{problem}</p>}
    </div>
  );
}
