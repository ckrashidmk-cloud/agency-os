import { lazy } from "react";

const RELOAD_FLAG = "__agency_os_chunk_reload__";

/**
 * React.lazy for route pages. After a new deploy, an open tab can ask for a page
 * file that no longer exists; reload the app once to fetch the new build instead
 * of showing a broken page. A second failure in a row is thrown as normal.
 */
export function lazyPage(importPage) {
  return lazy(async () => {
    try {
      const page = await importPage();
      sessionStorage.removeItem(RELOAD_FLAG);
      return page;
    } catch (error) {
      if (!sessionStorage.getItem(RELOAD_FLAG)) {
        sessionStorage.setItem(RELOAD_FLAG, "1");
        window.location.reload();
        return new Promise(() => {}); // keep showing the loader while the page reloads
      }
      sessionStorage.removeItem(RELOAD_FLAG);
      throw error;
    }
  });
}
