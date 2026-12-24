import React, { useEffect, useState } from "react";
import { ImageOff } from "lucide-react";
import { cn } from "@/lib/utils";
import { DISPLAY_SECONDS, isFileRef, openStoredFile, signedUrl } from "@/lib/fileStorage";
import { useToast } from "@/components/ui/use-toast";

/**
 * The link to show a stored file: signed for private references (renewed before
 * it runs out), unchanged for anything else.
 * @returns {{ url: string, failed: boolean }}
 */
export function useStoredFileUrl(value) {
  const [state, setState] = useState(() => ({ value, url: isFileRef(value) ? "" : value || "", failed: false }));
  useEffect(() => {
    if (!isFileRef(value)) {
      setState({ value, url: value || "", failed: false });
      return undefined;
    }
    let active = true;
    let timer;
    const load = () => signedUrl(value)
      .then((url) => {
        if (!active) return;
        setState({ value, url, failed: false });
        // Ask again shortly before the link runs out; the cache gives a new one then.
        timer = setTimeout(load, (DISPLAY_SECONDS - 120) * 1000);
      })
      .catch(() => active && setState({ value, url: "", failed: true }));
    setState((current) => (current.value === value ? current : { value, url: "", failed: false }));
    load();
    return () => { active = false; clearTimeout(timer); };
  }, [value]);
  return state.value === value ? state : { url: isFileRef(value) ? "" : value || "", failed: false };
}

function Unavailable({ className, label = "File not available" }) {
  return (
    <span role="img" aria-label={label} title={label} className={cn("inline-flex items-center justify-center bg-muted text-muted-foreground", className)}>
      <ImageOff className="h-4 w-4" aria-hidden="true" />
    </span>
  );
}

/** An image from storage. While the link is signed it shows a quiet placeholder; if it cannot be opened, "File not available". */
export function StoredImage({ src, alt = "", className, fallback = null, ...props }) {
  const { url, failed } = useStoredFileUrl(src);
  const [broken, setBroken] = useState(false);
  useEffect(() => setBroken(false), [url]);
  if (!src) return fallback;
  if (failed || broken) return fallback || <Unavailable className={className} />;
  if (!url) return <span aria-hidden="true" className={cn("inline-block animate-pulse bg-muted", className)} />;
  return <img src={url} alt={alt} className={className} onError={() => setBroken(true)} {...props} />;
}

export function StoredVideo({ src, className, ...props }) {
  const { url, failed } = useStoredFileUrl(src);
  if (failed) return <Unavailable className={className} />;
  if (!url) return <span aria-hidden="true" className={cn("inline-block animate-pulse bg-muted", className)} />;
  return <video src={url} className={className} {...props} />;
}

/** A link to a stored file. Private files open with a fresh 10-minute link when clicked. */
export function StoredFileLink({ href, children, className, ...props }) {
  const { toast } = useToast();
  if (!isFileRef(href)) {
    return <a href={href} target="_blank" rel="noreferrer" className={className} {...props}>{children}</a>;
  }
  const open = async (event) => {
    event.preventDefault();
    event.stopPropagation();
    try {
      await openStoredFile(href);
    } catch (error) {
      toast({ title: "Could not open the file", description: error?.message === "File not available" ? "It may have been removed, or you no longer have access to it." : error?.message, variant: "destructive" });
    }
  };
  return <a href="#" onClick={open} className={className} {...props}>{children}</a>;
}
