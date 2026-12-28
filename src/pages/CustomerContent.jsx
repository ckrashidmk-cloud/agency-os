import { useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { CalendarDays, CheckCircle2, ImageOff, MessageSquareText, RefreshCw } from "lucide-react";
import { customerPortalService } from "@/lib/customerPortalService";
import { groupPortalPosts, isChangedPostError, PORTAL_GROUPS, responseErrorMessage } from "@/lib/portalPosts";
import { PLATFORM_MAP } from "@/components/content/platforms";
import { formatDate } from "@/lib/format";
import { useToast } from "@/components/ui/use-toast";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { StoredImage, StoredVideo } from "@/components/StoredFile";

const platformNames = (post) => (post.platforms || []).map((value) => PLATFORM_MAP[value]?.label || value).join(", ");
// Only the client's own approval is "yours"; anything else was approved by the agency.
const approvalLabel = (post) => (post.client_decision === "approved" ? "You approved this post" : "Approved by your agency");
const when = (post) => [formatDate(post.publish_date), post.publish_time].filter(Boolean).join(" at ");

function Media({ item, className }) {
  if (item.type === "video") {
    return <StoredVideo src={item.url} controls preload="metadata" className={className} aria-label={item.name || "Post video"} />;
  }
  return <StoredImage src={item.url} alt={item.name || "Post image"} loading="lazy" className={className} />;
}

function PostCard({ post, onOpen }) {
  const cover = post.media?.[0];
  return (
    <li>
      <button
        type="button"
        onClick={() => onOpen(post)}
        className="flex w-full flex-col overflow-hidden rounded-xl border border-slate-200 bg-white text-left shadow-sm transition hover:border-primary/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
      >
        <div className="flex aspect-[4/3] w-full items-center justify-center bg-slate-100">
          {cover?.type === "video"
            ? <StoredVideo src={cover.url} muted preload="metadata" className="h-full w-full object-cover" aria-hidden="true" />
            : cover
              ? <StoredImage src={cover.url} alt="" loading="lazy" className="h-full w-full object-cover" />
              : <ImageOff className="h-8 w-8 text-slate-400" aria-hidden="true" />}
        </div>
        <span className="grid gap-1 p-3">
          <span className="font-medium break-words">{post.title || "Untitled post"}</span>
          <span className="text-xs text-slate-500 break-words">{platformNames(post)}</span>
          <span className="flex items-center gap-1 text-xs text-slate-500">
            <CalendarDays className="h-3.5 w-3.5" aria-hidden="true" />Publishing {when(post) || "date to be confirmed"}
          </span>
          {post.stage === "waiting" && post.approval_deadline && (
            <span className="text-xs font-medium text-amber-700">Please respond by {formatDate(post.approval_deadline)}</span>
          )}
          {post.stage === "approved" && (
            <span className="text-xs font-medium text-emerald-700">{approvalLabel(post)}</span>
          )}
          {post.stage !== "waiting" && post.client_comment && (
            <span className="line-clamp-2 text-xs text-slate-600">Your comment: “{post.client_comment}”</span>
          )}
          {post.stage === "waiting" && post.client_previous_comment && (
            <span className="line-clamp-2 text-xs text-slate-600">Your previous comment: “{post.client_previous_comment}”</span>
          )}
        </span>
      </button>
    </li>
  );
}

function PostPreview({ post, open, onOpenChange, onResponded, onChanged }) {
  const { toast } = useToast();
  const [mode, setMode] = useState("view"); // view | confirm-approve | request-changes
  const [comment, setComment] = useState("");
  const [sending, setSending] = useState(false);
  const [notice, setNotice] = useState("");
  // The agency has not finished it: no approving yet, but changes can be requested.
  const [preparing, setPreparing] = useState(false);

  useEffect(() => {
    if (open) { setMode("view"); setComment(""); setNotice(""); setPreparing(false); }
  }, [open, post?.id]);

  if (!post) return null;
  const waiting = post.stage === "waiting";
  // Without a caption it cannot be approved (the database says the same).
  const stillPreparing = waiting && (preparing || !String(post.caption || "").trim());

  const send = async (approve) => {
    if (sending) return;
    if (!approve && !comment.trim()) return;
    setSending(true);
    try {
      await customerPortalService.respondToPost(post.id, { approve, comment: approve ? "" : comment.trim(), version: post.version });
      toast({
        title: approve ? "Post approved" : "Changes requested",
        description: approve ? "Thank you. We will schedule it as planned." : "Thank you. We will update the post and send it back to you.",
      });
      onResponded();
    } catch (error) {
      const message = responseErrorMessage(error);
      if (isStillPreparing(error)) {
        setPreparing(true);
        setMode("view");
      } else if (isChangedPostError(error)) {
        setMode("view");
        setNotice(message);
        await onChanged(post.id);
      } else {
        toast({ title: "Response not saved", description: message, variant: "destructive" });
        if (/no longer waiting/.test(message)) onResponded();
      }
    } finally {
      setSending(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[94vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="break-words">{post.title || "Untitled post"}</DialogTitle>
          <DialogDescription>
            {[platformNames(post), post.content_format].filter(Boolean).join(" · ")}
          </DialogDescription>
        </DialogHeader>

        {stillPreparing && (
          <p role="status" className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm text-slate-700 dark:border-border dark:bg-muted dark:text-foreground">This post is still being prepared. We will let you know when it is ready to approve. You can still request changes.</p>
        )}
        {notice && (
          <p role="alert" className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-100">{notice}</p>
        )}

        <div className="grid gap-4">
          {(post.media || []).length > 0 ? (
            <div className="grid gap-2 sm:grid-cols-2">
              {post.media.map((item, index) => (
                <Media key={`${item.url}-${index}`} item={item} className="max-h-[60vh] w-full rounded-lg border border-border bg-muted object-contain" />
              ))}
            </div>
          ) : (
            <p className="rounded-lg border border-dashed border-border p-4 text-center text-sm text-muted-foreground">No images or video have been added to this post yet.</p>
          )}

          <dl className="grid gap-3 text-sm sm:grid-cols-2">
            <div><dt className="text-xs text-muted-foreground">Publishing</dt><dd className="font-medium">{when(post) || "To be confirmed"}</dd></div>
            {waiting && post.approval_deadline && (
              <div><dt className="text-xs text-muted-foreground">Please respond by</dt><dd className="font-medium">{formatDate(post.approval_deadline)}</dd></div>
            )}
          </dl>

          <section aria-label="Caption">
            <h3 className="mb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">Caption</h3>
            <p className="whitespace-pre-wrap break-words text-sm">{post.caption || "No caption yet."}</p>
            {post.hashtags && <p className="mt-2 whitespace-pre-wrap break-words text-sm text-primary">{post.hashtags}</p>}
          </section>

          {!waiting && post.client_comment && (
            <p className="rounded-lg bg-muted p-3 text-sm"><span className="font-medium">Your comment:</span> “{post.client_comment}”</p>
          )}
          {waiting && post.client_previous_comment && (
            <p className="rounded-lg bg-muted p-3 text-sm"><span className="font-medium">Your previous comment:</span> “{post.client_previous_comment}”</p>
          )}
          {post.stage === "approved" && <p className="flex items-center gap-2 text-sm text-emerald-700 dark:text-emerald-400"><CheckCircle2 className="h-4 w-4" aria-hidden="true" />{approvalLabel(post)}.</p>}
          {post.stage === "changes_requested" && <p className="text-sm text-amber-700 dark:text-amber-400">You asked for changes. We will send the updated post back to you.</p>}

          {waiting && mode === "request-changes" && (
            <div className="grid gap-1.5">
              <Label htmlFor="portal-change-request">What would you like changed? *</Label>
              <Textarea
                id="portal-change-request"
                rows={4}
                autoFocus
                maxLength={2000}
                value={comment}
                onChange={(event) => setComment(event.target.value)}
                placeholder="For example: please use the blue logo and mention the offer ends on Sunday."
              />
            </div>
          )}
          {waiting && mode === "confirm-approve" && (
            <p role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-950 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-100">
              Approve this post as shown? It will be scheduled to publish {when(post) || "on the planned date"}.
            </p>
          )}
        </div>

        {waiting && (
          <div className="sticky bottom-[-1.5rem] -mx-6 -mb-6 max-sm:bottom-[-1rem] flex flex-wrap justify-end gap-2 border-t border-border bg-background px-6 py-3 max-sm:-mx-4 max-sm:-mb-4 max-sm:px-4">
            {mode === "view" && (
              <>
                <Button type="button" variant="outline" onClick={() => setMode("request-changes")}><MessageSquareText className="mr-2 h-4 w-4" aria-hidden="true" />Request changes</Button>
                {!stillPreparing && <Button type="button" onClick={() => setMode("confirm-approve")}><CheckCircle2 className="mr-2 h-4 w-4" aria-hidden="true" />Approve</Button>}
              </>
            )}
            {mode === "confirm-approve" && (
              <>
                <Button type="button" variant="ghost" onClick={() => setMode("view")} disabled={sending}>Back</Button>
                <Button type="button" onClick={() => send(true)} disabled={sending}>{sending ? "Approving…" : "Yes, approve"}</Button>
              </>
            )}
            {mode === "request-changes" && (
              <>
                <Button type="button" variant="ghost" onClick={() => setMode("view")} disabled={sending}>Back</Button>
                <Button type="button" onClick={() => send(false)} disabled={sending || !comment.trim()}>{sending ? "Sending…" : "Send request"}</Button>
              </>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** The database refused the approval because the post is not finished (no caption or image). */
export function isStillPreparing(error) {
  return error?.code === "P0422" || /still being prepared/i.test(error?.message || "");
}

export default function CustomerContent() {
  const [posts, setPosts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [tab, setTab] = useState("waiting");
  const [selectedId, setSelectedId] = useState("");

  const load = useCallback(async () => {
    setError("");
    try {
      const items = await customerPortalService.listPosts();
      setPosts(Array.isArray(items) ? items : items?.items || []);
      return items;
    } catch (loadError) {
      console.error("Portal posts failed to load:", loadError);
      setError("We could not load your posts. Please check your connection and try again.");
      return null;
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const groups = useMemo(() => groupPortalPosts(posts), [posts]);
  const selected = posts.find((post) => post.id === selectedId) || null;
  const current = PORTAL_GROUPS.find((group) => group.key === tab);

  // ?post=<id> (from a notification) opens that post once the list has loaded.
  // Posts of another client are never sent here, so they cannot open.
  const [searchParams, setSearchParams] = useSearchParams();
  const [linkMissing, setLinkMissing] = useState(false);
  useEffect(() => {
    const linked = searchParams.get("post");
    if (!linked || loading) return;
    const found = posts.find((post) => post.id === linked);
    if (found) {
      const group = PORTAL_GROUPS.find((item) => groups[item.key]?.some((post) => post.id === linked));
      if (group) setTab(group.key);
      setSelectedId(linked);
    }
    setLinkMissing(!found);
    setSearchParams((current) => { const next = new URLSearchParams(current); next.delete("post"); return next; }, { replace: true });
  }, [searchParams, loading]);  

  return (
    <div className="grid gap-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">Content</h1>
          <p className="text-sm text-slate-500">Review the posts we have prepared for you. Approve them, or tell us what to change.</p>
        </div>
        <Button type="button" variant="outline" size="sm" onClick={() => { setLoading(true); load(); }} disabled={loading}>
          <RefreshCw className={cn("mr-2 h-4 w-4", loading && "animate-spin")} aria-hidden="true" />Refresh
        </Button>
      </div>

      {linkMissing && <p role="status" className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">This post is no longer available to you.</p>}

      <div role="tablist" aria-label="Post lists" className="flex gap-2 overflow-x-auto">
        {PORTAL_GROUPS.map((group) => (
          <button
            key={group.key}
            type="button"
            role="tab"
            aria-selected={tab === group.key}
            onClick={() => setTab(group.key)}
            className={cn(
              "flex shrink-0 items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium transition-colors",
              tab === group.key ? "bg-primary text-primary-foreground" : "bg-white text-slate-600 hover:text-slate-900",
            )}
          >
            {group.label}
            <span className={cn("rounded-full px-1.5 text-xs", tab === group.key ? "bg-white/20" : "bg-slate-100")}>{groups[group.key].length}</span>
          </button>
        ))}
      </div>

      {loading && posts.length === 0 ? (
        <p role="status" className="rounded-xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-500">Loading your posts…</p>
      ) : error ? (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-900">
          <span>{error}</span>
          <Button type="button" variant="outline" size="sm" onClick={() => { setLoading(true); load(); }}>Try again</Button>
        </div>
      ) : groups[tab].length === 0 ? (
        <p className="rounded-xl border border-dashed border-slate-300 bg-white p-10 text-center text-sm text-slate-500">{current.empty}</p>
      ) : (
        <ul role="tabpanel" aria-label={current.label} className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {groups[tab].map((post) => <PostCard key={post.id} post={post} onOpen={(item) => setSelectedId(item.id)} />)}
        </ul>
      )}

      <PostPreview
        post={selected}
        open={Boolean(selected)}
        onOpenChange={(open) => { if (!open) setSelectedId(""); }}
        onResponded={async () => { setSelectedId(""); await load(); }}
        onChanged={async () => { await load(); }}
      />
    </div>
  );
}
