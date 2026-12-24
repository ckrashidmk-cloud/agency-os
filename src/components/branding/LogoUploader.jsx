import { db } from "@/lib/dataClient";
import { StoredImage } from "@/components/StoredFile";

import React, { useId, useRef, useState } from "react";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Upload, Trash2, ImageIcon } from "lucide-react";

/**
 * LogoUploader
 * Props:
 *   label      – field label shown above the drop zone
 *   value      – current URL (string)
 *   onChange   – callback(newUrl: string); "" removes the image
 *   aspect     – "square" (default) | "wide"  controls preview dimensions
 *   hint       – best size and file type, shown under the image
 *   accept     – file types the picker offers (default: any image)
 *   children   – extra preview shown under the buttons, for example the favicon at real size
 *   target     – where the file goes: { branding: true } (public branding images, the default)
 *                or { entity, recordId } (a private file of that record, such as a client logo)
 */
export default function LogoUploader({ label, value, onChange, aspect = "square", hint = "", accept = "image/*", children, target = { branding: true } }) {
  const inputRef = useRef(null);
  const hintId = useId();
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState("");

  const handleFile = async (file) => {
    if (!file) return;
    // Some browsers give .ico files no type, so the name is checked too.
    if (!file.type.startsWith("image/") && !/\.ico$/i.test(file.name || "")) {
      setError("Only image files are accepted.");
      return;
    }
    setError("");
    setUploading(true);
    try {
      const result = await db.integrations.Core.UploadFile(file, target);
      onChange(result.file_url || "");
    } catch (e) {
      console.error(e);
      setError("Upload failed. Please try again.");
    } finally {
      setUploading(false);
      if (inputRef.current) inputRef.current.value = "";
    }
  };

  const handleDrop = (e) => {
    e.preventDefault();
    handleFile(e.dataTransfer.files?.[0]);
  };

  const pick = () => !uploading && inputRef.current?.click();
  const name = label ?? "image";

  return (
    <div className="space-y-2">
      {label && <Label className="text-sm font-medium">{label}</Label>}

      <div
        onDrop={handleDrop}
        onDragOver={(e) => e.preventDefault()}
        className={`relative flex flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed transition-colors
          ${value ? "border-primary/40 bg-primary/5" : "border-border bg-muted/30 hover:border-primary/50 hover:bg-muted/60"}
          ${aspect === "wide" ? "h-36 w-full" : "h-36 w-full"} cursor-pointer group`}
        onClick={pick}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), pick())}
        aria-label={value ? `Replace ${name}` : `Upload ${name}`}
        aria-describedby={hint ? hintId : undefined}
      >
        {value ? (
          <StoredImage src={value} alt={label ?? "uploaded image"} className="h-full w-full rounded-lg object-contain p-2" />
        ) : (
          <>
            {uploading ? (
              <div className="h-6 w-6 animate-spin rounded-full border-2 border-primary border-t-transparent" />
            ) : (
              <ImageIcon className="h-8 w-8 text-muted-foreground/60 group-hover:text-primary transition-colors" />
            )}
            <span className="text-xs text-muted-foreground">
              {uploading ? "Uploading…" : "Click or drag to upload"}
            </span>
          </>
        )}
      </div>

      {hint && <p id={hintId} className="text-xs text-muted-foreground">{hint}</p>}

      {/* Always visible, so they work by touch and keyboard, not only on hover. */}
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" size="sm" className="gap-2" onClick={pick} disabled={uploading} aria-label={value ? `Replace ${name}` : `Upload ${name}`}>
          <Upload className="h-4 w-4" />{uploading ? "Uploading…" : value ? "Replace" : "Upload"}
        </Button>
        {value && (
          <Button type="button" variant="outline" size="sm" className="gap-2 text-destructive hover:text-destructive" onClick={() => onChange("")} disabled={uploading} aria-label={`Remove ${name}`}>
            <Trash2 className="h-4 w-4" />Remove
          </Button>
        )}
      </div>

      {error && <p className="text-xs text-destructive" role="alert">{error}</p>}
      {children}

      <input
        ref={inputRef}
        type="file"
        accept={accept}
        className="hidden"
        onChange={(e) => handleFile(e.target.files?.[0])}
        id={`logo-uploader-${(label ?? "").replace(/\s+/g, "-").toLowerCase()}`}
      />
    </div>
  );
}
