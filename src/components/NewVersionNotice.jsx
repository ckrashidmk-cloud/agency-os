import React, { useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { NEW_VERSION_EVENT, isStaleBuildError, newVersionAnnounced } from "@/lib/staleBuild";

const refresh = () => window.location.reload();

/** A bar at the bottom: "New version available: Refresh". */
export function NewVersionBanner() {
  const [shown, setShown] = useState(newVersionAnnounced);
  useEffect(() => {
    const show = () => setShown(true);
    window.addEventListener(NEW_VERSION_EVENT, show);
    if (newVersionAnnounced()) setShown(true);
    return () => window.removeEventListener(NEW_VERSION_EVENT, show);
  }, []);
  if (!shown) return null;
  return (
    <div role="alert" className="fixed inset-x-0 bottom-0 z-[100] flex flex-wrap items-center justify-center gap-3 border-t bg-card p-3 text-sm text-card-foreground shadow-lg">
      <span>New version available. Refresh to keep working.</span>
      <Button size="sm" onClick={refresh} className="min-h-11"><RefreshCw className="mr-2 h-4 w-4" aria-hidden="true" />Refresh</Button>
    </div>
  );
}

/**
 * Catches a page that could not load. A missing page file (an old version after
 * a deploy) says "New version available"; anything else says something went
 * wrong. Both offer Refresh, so nobody is left on "Loading…". `resetKey`
 * clears the message when it changes (the page address).
 */
export class PageErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { error: null, key: props.resetKey };
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  static getDerivedStateFromProps(props, state) {
    if (props.resetKey !== state.key) return { error: null, key: props.resetKey };
    return null;
  }

  componentDidCatch(error) {
    console.error("Page failed to show:", error);
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    const stale = isStaleBuildError(error);
    return (
      <div role="alert" className={`mx-auto flex max-w-md flex-col items-center justify-center gap-3 p-6 text-center ${this.props.fullScreen ? "min-h-screen" : "py-20"}`}>
        <h2 className="text-lg font-semibold">{stale ? "New version available" : "This page could not be shown"}</h2>
        <p className="text-sm text-muted-foreground">
          {stale ? "The app was updated while this tab was open. Refresh to load the new version." : "Something went wrong. Refresh to try again."}
        </p>
        <Button onClick={refresh} className="min-h-11"><RefreshCw className="mr-2 h-4 w-4" aria-hidden="true" />Refresh</Button>
      </div>
    );
  }
}
