import { useEffect, useRef, useState } from "react";
import { Mic, Square, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";

const MAX_SECONDS = 5 * 60;

/**
 * The best recording format this browser has. MP4/AAC (iPhone, new Chrome and
 * Edge) plays everywhere; older Android Chrome and Firefox only record WebM/Opus.
 */
export function pickVoiceFormat(recorder = globalThis.MediaRecorder) {
  if (!recorder?.isTypeSupported) return { mimeType: "", ext: "m4a" };
  for (const [mimeType, ext] of [["audio/mp4;codecs=mp4a.40.2", "m4a"], ["audio/mp4", "m4a"], ["audio/webm;codecs=opus", "webm"], ["audio/webm", "webm"], ["audio/ogg;codecs=opus", "ogg"]]) {
    if (recorder.isTypeSupported(mimeType)) return { mimeType, ext };
  }
  return { mimeType: "", ext: "m4a" };
}

const clock = (seconds) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;

/** Record one voice note. `value` is the recorded File or null. */
export default function VoiceRecorder({ value, onChange, disabled = false }) {
  const [state, setState] = useState("idle");
  const [seconds, setSeconds] = useState(0);
  const [problem, setProblem] = useState("");
  const [preview, setPreview] = useState("");
  const recorderRef = useRef(null);
  const timerRef = useRef(null);

  useEffect(() => {
    if (!value) { setPreview(""); return undefined; }
    const url = URL.createObjectURL(value);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [value]);

  useEffect(() => () => {
    clearInterval(timerRef.current);
    recorderRef.current?.stream?.getTracks().forEach((track) => track.stop());
  }, []);

  const stop = () => {
    clearInterval(timerRef.current);
    if (recorderRef.current?.state === "recording") recorderRef.current.stop();
  };

  const start = async () => {
    setProblem("");
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      setProblem("This browser can't record. Attach a voice note from your phone instead.");
      return;
    }
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      setProblem("Allow the microphone to record a voice note.");
      return;
    }
    const format = pickVoiceFormat();
    const recorder = new MediaRecorder(stream, format.mimeType ? { mimeType: format.mimeType } : undefined);
    const chunks = [];
    recorder.ondataavailable = (event) => { if (event.data?.size) chunks.push(event.data); };
    recorder.onstop = () => {
      stream.getTracks().forEach((track) => track.stop());
      const type = (recorder.mimeType || format.mimeType || "audio/mp4").split(";")[0];
      const ext = type.includes("webm") ? "webm" : type.includes("ogg") ? "ogg" : "m4a";
      const blob = new Blob(chunks, { type });
      setState("idle");
      if (blob.size) onChange(new File([blob], `voice-note.${ext}`, { type }));
    };
    recorderRef.current = recorder;
    recorder.start();
    setSeconds(0);
    setState("recording");
    timerRef.current = setInterval(() => {
      setSeconds((current) => {
        if (current + 1 >= MAX_SECONDS) stop();
        return current + 1;
      });
    }, 1000);
  };

  if (value) {
    return (
      <div className="flex flex-wrap items-center gap-2 rounded-lg border p-2">
        {preview && <audio controls src={preview} className="h-11 max-w-full flex-1" aria-label="Your voice note" />}
        <Button type="button" variant="ghost" className="h-11" onClick={() => onChange(null)} disabled={disabled}>
          <Trash2 className="mr-2 h-4 w-4" aria-hidden="true" />Remove voice note
        </Button>
      </div>
    );
  }
  return (
    <div className="space-y-1">
      {state === "recording" ? (
        <Button type="button" variant="destructive" className="h-12 w-full" onClick={stop}>
          <Square className="mr-2 h-4 w-4" aria-hidden="true" />Stop recording ({clock(seconds)})
        </Button>
      ) : (
        <Button type="button" variant="outline" className="h-12 w-full" onClick={start} disabled={disabled}>
          <Mic className="mr-2 h-4 w-4" aria-hidden="true" />Record voice note
        </Button>
      )}
      {state === "recording" && <p className="text-xs text-muted-foreground" role="status">Recording… up to 5 minutes.</p>}
      {problem && <p className="text-sm text-destructive" role="alert">{problem}</p>}
    </div>
  );
}
