import React from "react";
import { cn } from "@/lib/utils";

export default function PageHeader({ title, description, action, className = "" }) {
  return (
    <div className={cn("mb-6 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between", className)}>
      <div className="min-w-0">
        <h1 className="font-heading text-2xl font-bold tracking-tight break-words">{title}</h1>
        {description && <p className="mt-1 text-sm text-muted-foreground">{description}</p>}
      </div>
      {action && <div className="flex min-w-0 max-w-full flex-wrap gap-2 sm:shrink-0 [&>div]:flex-wrap">{action}</div>}
    </div>
  );
}