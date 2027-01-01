// A stand-in Supabase client for sign-in tests. It counts every server call and
// behaves like supabase-js for what AuthContext uses: getSession, getUser,
// onAuthStateChange (with INITIAL_SESSION sent soon after subscribing), signOut,
// the manage-auth-settings function and the profile and settings tables.

export function createFakeSupabase() {
  const state = {
    session: { user: { id: "u1" } },
    authUser: { id: "u1", email: "asha@example.com", email_confirmed_at: "2026-01-01", app_metadata: { provider: "email" } },
    profile: { id: "u1", email: "asha@example.com", full_name: "Asha", role: "admin", status: "active", department: "", client_record_id: null, customer_owner: false },
    account: { username: "asha", display_name: "Asha", avatar_url: "" },
    // Set to an Error to make the next server calls fail (a lost connection).
    networkError: null,
    // Or only these calls fail that way: "getUser", "authSettings", "agency_profiles", "user_account_profiles".
    downFor: [],
    calls: { getUser: 0, authSettings: 0, agency_profiles: 0, user_account_profiles: 0, workspaceSettings: 0 },
    listeners: [],
  };
  const total = () => Object.values(state.calls).reduce((sum, value) => sum + value, 0);
  const down = (name) => Boolean(state.networkError) || (state.downFor || []).includes(name);
  const emit = (event, session = state.session) => state.listeners.forEach((listener) => listener(event, session));

  const table = (name) => {
    const result = () => {
      if (name === "agency_profiles") state.calls.agency_profiles += 1;
      if (name === "user_account_profiles") state.calls.user_account_profiles += 1;
      if (name === "agency_records") state.calls.workspaceSettings += 1;
      if (down(name)) return { data: null, error: { message: "TypeError: Failed to fetch", details: "", hint: "", code: "" } };
      if (name === "agency_profiles") return { data: state.profile, error: null };
      if (name === "user_account_profiles") return { data: state.account, error: null };
      return { data: { record_id: "ws", payload: { workspace_name: "Pumpkin" } }, error: null };
    };
    const builder = {
      select: () => builder, eq: () => builder, order: () => builder, limit: () => builder,
      maybeSingle: async () => result(),
      single: async () => result(),
    };
    return builder;
  };

  const client = {
    auth: {
      getSession: async () => ({ data: { session: state.session }, error: null }),
      getUser: async () => {
        state.calls.getUser += 1;
        if (down("getUser")) return { data: { user: null }, error: Object.assign(new Error("Failed to fetch"), { name: "AuthRetryableFetchError", status: 0 }) };
        return { data: { user: state.session ? state.authUser : null }, error: null };
      },
      onAuthStateChange: (callback) => {
        state.listeners.push(callback);
        // Like supabase-js: the initial session arrives just after subscribing.
        setTimeout(() => callback("INITIAL_SESSION", state.session), 0);
        return { data: { subscription: { unsubscribe: () => { state.listeners = state.listeners.filter((item) => item !== callback); } } } };
      },
      signOut: async () => { state.session = null; emit("SIGNED_OUT", null); return { error: null }; },
    },
    functions: {
      invoke: async () => {
        state.calls.authSettings += 1;
        if (down("authSettings")) return { data: null, error: Object.assign(new Error("Failed to send a request to the Edge Function"), { name: "FunctionsFetchError" }) };
        return { data: { settings: { email_password_enabled: true, google_login_enabled: true, email_verification_required: false }, providers: { email: true, google: true } }, error: null };
      },
    },
    from: table,
  };
  return { client, state, emit, total, resetCalls: () => { Object.keys(state.calls).forEach((key) => { state.calls[key] = 0; }); } };
}
