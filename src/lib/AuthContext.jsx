import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { authService, isAccessDenied, isNetworkError } from "@/lib/authService";
import { isDevelopmentAuthBypass, isSupabaseConfigured } from "@/lib/supabaseClient";

const AuthContext = createContext(null);

// What a check must change on screen. Anything else (a refreshed token, the last
// sign-in time) keeps the same user object, so pages and forms stay as they are.
const USER_FIELDS = [
  "id", "email", "role", "status", "department", "client_record_id", "customer_owner",
  "full_name", "username", "display_name", "avatar_url", "profile_photo_url", "email_confirmed_at",
];
const fingerprint = (user) => JSON.stringify(USER_FIELDS.map((key) => user?.[key] ?? null));
export const sameUser = (a, b) => Boolean(a && b) && fingerprint(a) === fingerprint(b);

// After a failed check (a lost connection), try again after these waits.
export const RETRY_DELAYS_MS = [5000, 15000, 30000, 60000];

// The first check could not reach the server: nobody is signed in on screen (no private
// data), the address stays, and ProtectedRoute shows this with Try again.
export const OFFLINE_ERROR = Object.freeze({ type: "offline", message: "No connection. Trying again…" });

export const AuthProvider = ({ children }) => {
  const [user, setUser] = useState(null);
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [isLoadingAuth, setIsLoadingAuth] = useState(true);
  const [authError, setAuthError] = useState(null);
  const [authChecked, setAuthChecked] = useState(false);
  const userRef = useRef(null);
  const inFlight = useRef(null);
  const generation = useRef(0);
  const retryTimer = useRef(null);
  const retryCount = useRef(0);
  // True while the first check is waiting for the connection: retries keep the
  // "No connection" screen instead of swapping it for the loading spinner.
  const offline = useRef(false);
  const [retrying, setRetrying] = useState(false);

  const clearRetry = useCallback(() => {
    clearTimeout(retryTimer.current);
    retryTimer.current = null;
    retryCount.current = 0;
  }, []);

  const signedOut = useCallback((error = null) => {
    offline.current = false;
    userRef.current = null;
    setUser(null);
    setIsAuthenticated(false);
    setAuthError(error);
    setAuthChecked(true);
  }, []);

  /**
   * Check who is signed in.
   *   First check, or a different person: the full loading state (pages wait).
   *   background: the same person is already signed in, so the page stays on
   *     screen. A refusal (signed out, inactive, removed) still takes effect at
   *     once; a lost connection keeps the page and tries again.
   *   force: start a new check even if one is running (a different person).
   * Checks at the same moment share one request.
   */
  const checkUserAuth = useCallback(async ({ background = false, force = false } = {}) => {
    if (["/invite/accept", "/portal/invite/accept"].includes(window.location.pathname)) {
      signedOut();
      setIsLoadingAuth(false);
      return null;
    }

    if (isDevelopmentAuthBypass) {
      const preview = userRef.current?.is_development_preview ? userRef.current : {
        id: "local-development-preview",
        email: "development-preview@localhost",
        full_name: "Development Preview",
        role: "user",
        status: "active",
        is_development_preview: true,
      };
      userRef.current = preview;
      setUser(preview);
      setIsAuthenticated(true);
      setAuthError(null);
      setAuthChecked(true);
      setIsLoadingAuth(false);
      return null;
    }

    if (!isSupabaseConfigured) {
      signedOut();
      setIsLoadingAuth(false);
      return null;
    }

    if (inFlight.current && !force) return inFlight.current;
    const quiet = background && Boolean(userRef.current);
    const id = ++generation.current;
    if (!quiet) {
      if (force) userRef.current = null;
      if (offline.current) {
        setRetrying(true);
      } else {
        setIsLoadingAuth(true);
        setAuthError(null);
      }
    }
    const promise = (async () => {
      try {
        const next = await authService.getCurrentUser();
        if (id !== generation.current) return userRef.current;
        clearRetry();
        if (!next) {
          signedOut();
          return null;
        }
        offline.current = false;
        const kept = sameUser(userRef.current, next) ? userRef.current : next;
        userRef.current = kept;
        setUser(kept);
        setIsAuthenticated(true);
        setAuthError(null);
        setAuthChecked(true);
        return kept;
      } catch (error) {
        if (id !== generation.current) return userRef.current;
        if (quiet && !isAccessDenied(error)) {
          // The check could not finish (a lost connection): keep the page and try again.
          console.warn("Background account check failed; trying again:", error?.message || error);
          const delay = RETRY_DELAYS_MS[Math.min(retryCount.current, RETRY_DELAYS_MS.length - 1)];
          retryCount.current += 1;
          clearTimeout(retryTimer.current);
          retryTimer.current = setTimeout(() => checkUserAuth({ background: true }), delay);
          return userRef.current;
        }
        if (isNetworkError(error)) {
          // The first check could not reach the server. Not an answer: stay on this
          // address, show nobody's data, and try again.
          console.warn("Account check could not reach the server; trying again:", error?.message || error);
          offline.current = true;
          userRef.current = null;
          setUser(null);
          setIsAuthenticated(false);
          setAuthError(OFFLINE_ERROR);
          setAuthChecked(true);
          const delay = RETRY_DELAYS_MS[Math.min(retryCount.current, RETRY_DELAYS_MS.length - 1)];
          retryCount.current += 1;
          clearTimeout(retryTimer.current);
          retryTimer.current = setTimeout(() => checkUserAuth(), delay);
          return null;
        }
        console.error("Authentication check failed:", error);
        clearRetry();
        signedOut({ type: "auth_required", message: error?.message || "Could not verify your account." });
        return null;
      } finally {
        if (id === generation.current) {
          inFlight.current = null;
          if (!quiet) {
            setIsLoadingAuth(false);
            setRetrying(false);
          }
        }
      }
    })();
    inFlight.current = promise;
    return promise;
  }, [clearRetry, signedOut]);

  useEffect(() => {
    checkUserAuth();
    if (!isSupabaseConfigured || isDevelopmentAuthBypass) return undefined;
    const { data: { subscription } } = authService.onAuthStateChange((session, event) => {
      if (!session) {
        // Signed out (here or in another tab): at once.
        generation.current += 1;
        inFlight.current = null;
        clearRetry();
        signedOut();
        setIsLoadingAuth(false);
        return;
      }
      // The first check above already covers the session the page opened with.
      if (event === "INITIAL_SESSION") return;
      // SIGNED_IN comes again each time the tab is shown, and TOKEN_REFRESHED every
      // hour: for the same person, check in the background and keep the page.
      const samePerson = Boolean(userRef.current) && session.user?.id === userRef.current.id;
      queueMicrotask(() => checkUserAuth(samePerson ? { background: true } : { force: true }));
    });
    // Back online after a failed check: try at once.
    const online = () => { if (retryTimer.current) { clearRetry(); checkUserAuth({ background: true }); } };
    window.addEventListener("online", online);
    return () => {
      subscription.unsubscribe();
      window.removeEventListener("online", online);
      clearTimeout(retryTimer.current);
    };
  }, [checkUserAuth, clearRetry, signedOut]);

  const logout = useCallback(async () => {
    if (isDevelopmentAuthBypass) return;
    try {
      await authService.signOut();
      generation.current += 1;
      inFlight.current = null;
      clearRetry();
      signedOut();
    } catch (error) {
      console.error("Logout failed:", error);
      setAuthError({ type: "logout_failed", message: error?.message || "Could not sign out." });
      throw error;
    }
  }, [clearRetry, signedOut]);

  /** Try again now (the "Try again" button); the waits start over if it fails. */
  const retryAuth = useCallback(() => {
    clearRetry();
    return checkUserAuth();
  }, [checkUserAuth, clearRetry]);

  const navigateToLogin = useCallback(() => {
    window.location.assign("/login");
  }, []);

  const value = useMemo(() => ({
    user,
    isAuthenticated,
    isLoadingAuth,
    isLoadingPublicSettings: false,
    authError,
    authChecked,
    authRetrying: retrying,
    isDevelopmentAuthBypass,
    checkUserAuth,
    retryAuth,
    navigateToLogin,
    logout,
  }), [user, isAuthenticated, isLoadingAuth, authError, authChecked, retrying, checkUserAuth, retryAuth, navigateToLogin, logout]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) throw new Error("useAuth must be used within AuthProvider");
  return context;
};

export default AuthContext;
