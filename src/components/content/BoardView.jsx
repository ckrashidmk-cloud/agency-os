import React, { useState } from "react";
import { PLATFORM_MAP } from "./platforms";
import LateBadge from "./LateBadge";
import { ClientChangesBadge } from "./ClientDecision";
import { movableStages, POST_STAGES, postStage, stageLabel } from "@/lib/postRules";
import { postPlatforms } from "@/lib/contentPlanning";

/**
 * Posts in columns by stage. Drag a card to another column, or use its
 * "Move to" menu (phones and keyboards). Only stages the user may use are offered;
 * the page re-checks every move against the same rules before saving.
 */
export default function BoardView({ posts, isAdmin, clientMap = {}, onMove, onOpen }) {
  const [dragOver, setDragOver] = useState("");
  const byStage = Object.fromEntries(POST_STAGES.map((stage) => [stage, []]));
  for (const post of posts) (byStage[postStage(post)] ||= []).push(post);
  const columns = POST_STAGES.filter((stage) => byStage[stage].length > 0 || !["revisions", "rejected", "failed"].includes(stage));

  return (
    <div className="overflow-x-auto rounded-xl border border-border bg-card p-2" aria-label="Board">
      <div className="flex gap-2">
        {columns.map((stage) => (
          <section
            key={stage}
            aria-label={`${stageLabel(stage)} column`}
            className={`flex w-[220px] shrink-0 flex-col rounded-lg border bg-muted/30 ${dragOver === stage ? "border-primary" : "border-border"}`}
            onDragOver={(event) => { event.preventDefault(); setDragOver(stage); }}
            onDragLeave={() => setDragOver((current) => (current === stage ? "" : current))}
            onDrop={(event) => {
              event.preventDefault();
              setDragOver("");
              const postId = event.dataTransfer.getData("text/plain");
              const post = posts.find((item) => item.id === postId);
              if (post && postStage(post) !== stage) onMove(post, stage);
            }}
          >
            <h3 className="flex items-center justify-between px-2 py-2 text-xs font-semibold capitalize">
              {stageLabel(stage)}
              <span className="rounded-full bg-background px-1.5 text-muted-foreground">{byStage[stage].length}</span>
            </h3>
            <ul className="grid min-h-[80px] gap-2 px-2 pb-2">
              {byStage[stage].map((post) => {
                const targets = movableStages(post, isAdmin);
                return (
                  <li
                    key={post.id}
                    draggable={targets.length > 0}
                    onDragStart={(event) => {
                      event.dataTransfer.setData("text/plain", post.id);
                      event.dataTransfer.effectAllowed = "move";
                    }}
                    className="rounded-md border border-border bg-card p-2 text-xs shadow-sm"
                  >
                    <button type="button" className="block w-full text-left focus-visible:outline-none focus-visible:underline" onClick={() => onOpen(post)}>
                      <span className="flex items-start justify-between gap-1">
                        <span className="min-w-0 font-semibold break-words">{post.title || "Untitled post"}</span>
                        <LateBadge reason={post.late} />
                      </span>
                      <ClientChangesBadge post={post} className="mt-1" />
                      <span className="mt-0.5 block truncate text-muted-foreground">
                        {postPlatforms(post).map((value) => PLATFORM_MAP[value]?.label || value).join(", ")}
                      </span>
                      <span className="block truncate text-muted-foreground">
                        {[clientMap[post.client_id]?.company_name, post.publish_date].filter(Boolean).join(" · ")}
                      </span>
                    </button>
                    {targets.length > 0 && (
                      <select
                        aria-label={`Move ${post.title || "post"} to`}
                        className="mt-1.5 h-7 w-full rounded border border-input bg-background px-1 text-xs"
                        value=""
                        onChange={(event) => { if (event.target.value) onMove(post, event.target.value); }}
                      >
                        <option value="">Move to…</option>
                        {targets.map((target) => <option key={target} value={target}>{stageLabel(target)}</option>)}
                      </select>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
      </div>
    </div>
  );
}
