import React from "react";
import { Plus } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { formatDate } from "@/lib/format";
import { postPlatforms } from "@/lib/contentPlanning";
import { PLATFORM_MAP } from "./platforms";
import LateBadge from "./LateBadge";

export default function DayPostsDialog({ open, onOpenChange, date, posts = [], importantDates = [], clientMap = {}, onPostClick, onAddPost }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85vh] max-w-lg overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{date ? formatDate(date) : ""}</DialogTitle>
          <DialogDescription>{posts.length} post{posts.length === 1 ? "" : "s"} on this day</DialogDescription>
        </DialogHeader>
        {importantDates.length > 0 && (
          <p className="text-sm text-amber-800 dark:text-amber-200">★ {importantDates.join(" · ")}</p>
        )}
        <ul className="divide-y divide-border rounded-lg border border-border">
          {posts.map((post) => {
            const stage = (post.workflow_stage || post.status || "planned").replaceAll("_", " ");
            return (
              <li key={post.id}>
                <button
                  type="button"
                  className="flex w-full items-start justify-between gap-3 px-3 py-2 text-left hover:bg-muted/50 focus-visible:bg-muted/50 focus-visible:outline-none"
                  onClick={() => onPostClick?.(post)}
                >
                  <span className="min-w-0">
                    <span className="block truncate text-sm font-medium">{post.publish_time && <span className="mr-1 text-primary">{post.publish_time}</span>}{post.title || "Untitled post"}</span>
                    <span className="block truncate text-xs text-muted-foreground">
                      {postPlatforms(post).map((value) => PLATFORM_MAP[value]?.label || value).join(", ")}
                      {clientMap[post.client_id]?.company_name ? ` · ${clientMap[post.client_id].company_name}` : ""}
                    </span>
                  </span>
                  <span className="flex shrink-0 items-center gap-1">
                    <LateBadge reason={post.late} />
                    <span className="rounded-full bg-muted px-2 py-0.5 text-xs capitalize text-muted-foreground">{stage}</span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onAddPost?.(date)}><Plus className="mr-2 h-4 w-4" />Add post on this day</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
