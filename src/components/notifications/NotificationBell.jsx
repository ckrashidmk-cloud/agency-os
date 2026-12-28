import React, { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Bell } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { db } from "@/lib/dataClient";
import { cn } from "@/lib/utils";
import { duePortalPosts, dueTasks, notificationService, timeAgo } from "@/lib/notifications";

export const CHECK_EVERY_MS = 60000;

/**
 * The bell: unread count, and the latest 30 notifications, newest first.
 * Checks every 60 seconds and when the person comes back to the tab, never while
 * the tab is hidden. It only updates its own count and list, so open forms on the
 * page are never reset.
 */
export default function NotificationBell({ user, className = "" }) {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [count, setCount] = useState(0);
  const [items, setItems] = useState(null);
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [due, setDue] = useState(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const userId = user?.id;
  const isCustomer = user?.role === "customer";
  const checking = useRef(false);

  const refreshCount = useCallback(async () => {
    if (!userId || checking.current) return;
    checking.current = true;
    try {
      setCount(await notificationService.unreadCount(userId));
    } catch {
      // A failed check is tried again on the next one; the bell keeps its last count.
    } finally {
      checking.current = false;
    }
  }, [userId]);

  const loadList = useCallback(async (onlyUnread = unreadOnly) => {
    setError("");
    try {
      setItems(await notificationService.list({ unreadOnly: onlyUnread }));
    } catch (loadError) {
      setError(loadError.message || "Could not load notifications.");
      setItems((current) => current || []);
    }
  }, [unreadOnly]);

  // Due today and overdue: from live data when the list opens; never stored.
  const loadDue = useCallback(async () => {
    try {
      if (isCustomer) {
        const posts = await db.entities.PortalPost.list("-updated_date", 200);
        setDue(duePortalPosts(posts || []));
      } else {
        const result = await db.entities.Task.filter({ assigned_to: userId }, { sort: "deadline", limit: 200 });
        setDue(dueTasks(result?.items || [], userId));
      }
    } catch {
      setDue(null);
    }
  }, [isCustomer, userId]);

  useEffect(() => {
    if (!userId) return undefined;
    refreshCount();
    const tick = () => { if (document.visibilityState === "visible") refreshCount(); };
    const timer = window.setInterval(tick, CHECK_EVERY_MS);
    const onVisible = () => { if (document.visibilityState === "visible") refreshCount(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [userId, refreshCount]);

  const changeOpen = (next) => {
    setOpen(next);
    setNotice("");
    if (next) {
      loadList();
      loadDue();
      refreshCount();
    }
  };

  const chooseFilter = (onlyUnread) => {
    setUnreadOnly(onlyUnread);
    loadList(onlyUnread);
  };

  const openItem = async (item) => {
    setNotice("");
    try {
      const link = await notificationService.open(item.id);
      setItems((current) => (current || []).map((entry) => (entry.id === item.id ? { ...entry, read_at: entry.read_at || new Date().toISOString() } : entry)));
      refreshCount();
      if (!link) {
        setNotice("You no longer have access to this.");
        return;
      }
      setOpen(false);
      navigate(link);
    } catch (openError) {
      setNotice(openError.message || "Could not open it. Please try again.");
    }
  };

  const markAll = async () => {
    try {
      await notificationService.markAllRead(userId);
      setItems((current) => (current || []).map((entry) => ({ ...entry, read_at: entry.read_at || new Date().toISOString() })).filter((entry) => !unreadOnly || !entry.read_at));
      setCount(0);
    } catch (markError) {
      setNotice(markError.message || "Could not mark them as read.");
    }
  };

  const toggleRead = async (item) => {
    try {
      await notificationService.setRead(item.id, !item.read_at);
      setItems((current) => (current || []).map((entry) => (entry.id === item.id ? { ...entry, read_at: entry.read_at ? null : new Date().toISOString() } : entry)));
      refreshCount();
    } catch (markError) {
      setNotice(markError.message || "Could not change it.");
    }
  };

  const dueLink = isCustomer ? (post) => `/portal/content?post=${post.id}` : (task) => `/tasks?task=${task.id}`;
  const dueName = (entry) => entry.title || "Untitled";
  const dueGroups = due ? [["Overdue", due.overdue], ["Due today", due.today]].filter(([, list]) => list.length) : [];
  const label = count ? `Notifications, ${count} unread` : "Notifications";

  return (
    <Popover open={open} onOpenChange={changeOpen}>
      <PopoverTrigger asChild>
        <button type="button" aria-label={label} className={cn("relative flex h-11 w-11 items-center justify-center rounded-md hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", className)}>
          <Bell className="h-5 w-5" aria-hidden="true" />
          {count > 0 && (
            <span aria-hidden="true" className="absolute right-1 top-1 flex h-5 min-w-5 items-center justify-center rounded-full bg-rose-600 px-1 text-[11px] font-semibold leading-none text-white">{count > 99 ? "99+" : count}</span>
          )}
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" sideOffset={6} collisionPadding={8} className="w-[min(92vw,380px)] p-0" aria-label="Your notifications">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b px-3 py-2">
          <h2 className="text-sm font-semibold">Notifications</h2>
          <div className="flex items-center gap-1 text-xs">
            <button type="button" aria-pressed={!unreadOnly} onClick={() => chooseFilter(false)} className={cn("min-h-9 rounded-md px-2", !unreadOnly && "bg-muted font-medium")}>All</button>
            <button type="button" aria-pressed={unreadOnly} onClick={() => chooseFilter(true)} className={cn("min-h-9 rounded-md px-2", unreadOnly && "bg-muted font-medium")}>Unread only</button>
            <button type="button" onClick={markAll} className="min-h-9 rounded-md px-2 font-medium text-primary hover:underline">Mark all as read</button>
          </div>
        </div>
        <div className="max-h-[70vh] overflow-y-auto overscroll-contain">
          {dueGroups.map(([title, list]) => (
            <section key={title} aria-label={title} className="border-b px-3 py-2">
              <p className={cn("text-xs font-semibold uppercase tracking-wide", title === "Overdue" ? "text-rose-700 dark:text-rose-300" : "text-amber-800 dark:text-amber-300")}>{title} ({list.length})</p>
              <ul className="mt-1 grid gap-0.5">
                {list.slice(0, 5).map((entry) => (
                  <li key={entry.id}>
                    <button type="button" onClick={() => { setOpen(false); navigate(dueLink(entry)); }} className="min-h-9 w-full truncate rounded px-1 text-left text-sm hover:bg-muted">{dueName(entry)}</button>
                  </li>
                ))}
              </ul>
              {list.length > 5 && <p className="px-1 text-xs text-muted-foreground">and {list.length - 5} more</p>}
            </section>
          ))}
          {notice && <p role="status" className="border-b px-3 py-2 text-sm text-amber-800 dark:text-amber-300">{notice}</p>}
          {error && <p role="alert" className="px-3 py-2 text-sm text-destructive">{error}</p>}
          {items === null ? (
            <p className="px-3 py-6 text-center text-sm text-muted-foreground">Loading…</p>
          ) : items.length === 0 ? (
            <p className="px-3 py-6 text-center text-sm text-muted-foreground">{unreadOnly ? "No unread notifications." : "Nothing here yet."}</p>
          ) : (
            <ul aria-label="Notification list">
              {items.map((item) => (
                <li key={item.id} className={cn("flex items-start gap-2 border-b px-3 py-2 last:border-b-0", !item.read_at && "bg-primary/5")}>
                  <button type="button" onClick={() => openItem(item)} className="min-w-0 flex-1 text-left" aria-label={`${item.read_at ? "" : "Unread: "}${item.title}`}>
                    <span className={cn("block break-words text-sm", !item.read_at && "font-semibold")}>{item.title}</span>
                    {item.body && <span className="mt-0.5 block break-words text-xs text-muted-foreground">{item.body}</span>}
                    <span className="mt-0.5 block text-xs text-muted-foreground">
                      {timeAgo(item.updated_at)}{item.repeat_count > 1 ? ` · changed ${item.repeat_count} times` : ""}{item.available === false ? " · No longer available" : ""}
                    </span>
                  </button>
                  <button type="button" onClick={() => toggleRead(item)} className="min-h-9 shrink-0 rounded px-1 text-xs text-muted-foreground hover:underline">{item.read_at ? "Mark unread" : "Mark read"}</button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
