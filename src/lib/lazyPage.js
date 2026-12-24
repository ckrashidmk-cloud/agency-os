import { lazy } from "react";
import { announceNewVersion, clearReloadFlag, isStaleBuildError, reloadOnce } from "@/lib/staleBuild";

// If the reload is held up (for example by an "unsaved changes" question), stop
// waiting and show the "New version available" message.
export const RELOAD_GIVE_UP_MS = 8000;

/**
 * React.lazy for route pages. After a new deploy, an open tab can ask for a page
 * file that no longer exists: reload once to fetch the new version. If that
 * already happened, or the reload does not go ahead, the error is thrown, and
 * the error boundary and banner say "New version available: Refresh".
 */
export function lazyPage(importPage) {
  return lazy(async () => {
    try {
      const page = await importPage();
      clearReloadFlag();
      return page;
    } catch (error) {
      if (!isStaleBuildError(error)) throw error;
      if (reloadOnce()) {
        return new Promise((_resolve, reject) => {
          setTimeout(() => { announceNewVersion(); reject(error); }, RELOAD_GIVE_UP_MS);
        });
      }
      announceNewVersion();
      throw error;
    }
  });
}
