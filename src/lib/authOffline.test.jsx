// A short internet drop while the app checks who is signed in: the person stays on the
// same address and sees "No connection. Trying again…", never the login page and never
// anyone's data. Only a real signed-out or refused answer goes to login.
import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";

const fake = vi.hoisted(() => ({ current: null }));
vi.mock("@/lib/supabaseClient", async () => {
  const { createFakeSupabase } = await import("@/test/fakeSupabase");
  fake.current = createFakeSupabase();
  return { supabase: fake.current.client, requireSupabase: () => fake.current.client, isSupabaseConfigured: true, isDevelopmentAuthBypass: false };
});

import { AuthProvider, RETRY_DELAYS_MS, useAuth } from "@/lib/AuthContext";
import { isNetworkError } from "@/lib/authService";
import ProtectedRoute from "@/components/ProtectedRoute";

function PrivatePage() {
  const { user } = useAuth();
  return <p>Private invoices of {user?.full_name}</p>;
}
function Address() {
  const location = useLocation();
  return <p data-testid="address">{location.pathname}{location.search}</p>;
}

const renderApp = (path = "/invoices?status=draft") => render(
  <AuthProvider>
    <MemoryRouter initialEntries={[path]}>
      <Address />
      <Routes>
        <Route path="/login" element={<p>Login page</p>} />
        <Route element={<ProtectedRoute unauthenticatedElement={<p>Login page</p>} />}>
          <Route path="/invoices" element={<PrivatePage />} />
        </Route>
      </Routes>
    </MemoryRouter>
  </AuthProvider>,
);

const SAVED_DELAYS = [...RETRY_DELAYS_MS];
const useShortDelays = () => { RETRY_DELAYS_MS.splice(0, RETRY_DELAYS_MS.length, 60, 60, 60, 60); };
const noPrivateData = () => {
  expect(screen.queryByText(/Private invoices/)).toBeNull();
  expect(screen.queryByText("Login page")).toBeNull();
};

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const { state } = fake.current;
  state.session = { user: { id: "u1" } };
  state.authUser = { id: "u1", email: "asha@example.com", email_confirmed_at: "2026-01-01", app_metadata: { provider: "email" } };
  state.profile = { id: "u1", email: "asha@example.com", full_name: "Asha", role: "admin", status: "active", department: "", client_record_id: null, customer_owner: false };
  state.account = { username: "asha", display_name: "Asha", avatar_url: "" };
  state.networkError = null;
  state.downFor = [];
  state.listeners = [];
  fake.current.resetCalls();
});
afterEach(() => {
  RETRY_DELAYS_MS.splice(0, RETRY_DELAYS_MS.length, ...SAVED_DELAYS);
});

describe("the connection drops during the sign-in check", () => {
  for (const [what, failing] of [
    ["the sign-in server (AuthRetryableFetchError)", ["getUser"]],
    ["the sign-in settings (Edge Function)", ["authSettings"]],
    ["the membership lookup (Failed to fetch)", ["agency_profiles"]],
    ["the account profile lookup", ["user_account_profiles"]],
  ]) {
    it(`${what}: same address, "No connection", Try again, no private data, no login page`, async () => {
      fake.current.state.downFor = failing;
      renderApp();
      expect(await screen.findByRole("alert")).toHaveTextContent("No connection. Trying again…");
      expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
      expect(screen.getByTestId("address")).toHaveTextContent("/invoices?status=draft");
      noPrivateData();
    });
  }

  it("recovered: it tries again by itself and opens the page at the same address", async () => {
    useShortDelays();
    fake.current.state.networkError = new Error("offline");
    renderApp();
    await screen.findByText("No connection. Trying again…");
    // Still down at the first retry: still the same screen, with nothing private.
    await waitFor(() => expect(fake.current.state.calls.getUser).toBeGreaterThanOrEqual(2));
    expect(screen.getByText("No connection. Trying again…")).toBeInTheDocument();
    noPrivateData();
    fake.current.state.networkError = null;
    expect(await screen.findByText("Private invoices of Asha", {}, { timeout: 3000 })).toBeInTheDocument();
    expect(screen.getByTestId("address")).toHaveTextContent("/invoices?status=draft");
    expect(screen.queryByText(/No connection/)).toBeNull();
  });

  it("recovered: Try again opens it at once", async () => {
    const user = userEvent.setup();
    fake.current.state.networkError = new Error("offline");
    renderApp();
    await screen.findByText("No connection. Trying again…");
    fake.current.state.networkError = null;
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Private invoices of Asha")).toBeInTheDocument();
    expect(screen.getByTestId("address")).toHaveTextContent("/invoices?status=draft");
  });

  it("recovered: back online tries again at once", async () => {
    fake.current.state.networkError = new Error("offline");
    renderApp();
    await screen.findByText("No connection. Trying again…");
    fake.current.state.networkError = null;
    await act(async () => { window.dispatchEvent(new Event("online")); });
    expect(await screen.findByText("Private invoices of Asha")).toBeInTheDocument();
  });
});

describe("a real answer still goes to login", () => {
  it("really signed out (no session): login, no retry screen", async () => {
    fake.current.state.session = null;
    renderApp();
    expect(await screen.findByText("Login page")).toBeInTheDocument();
    expect(screen.queryByText(/No connection/)).toBeNull();
  });

  it("signed out on the server (the session is refused): login", async () => {
    const original = fake.current.client.auth.getUser;
    fake.current.client.auth.getUser = async () => ({ data: { user: null }, error: Object.assign(new Error("invalid JWT"), { status: 401 }) });
    try {
      renderApp();
      expect(await screen.findByText("Login page")).toBeInTheDocument();
      expect(screen.queryByText(/No connection/)).toBeNull();
    } finally {
      fake.current.client.auth.getUser = original;
    }
  });

  it("refused (inactive account): login", async () => {
    fake.current.state.profile = { ...fake.current.state.profile, status: "inactive" };
    renderApp();
    expect(await screen.findByText("Login page")).toBeInTheDocument();
  });

  it("dropped, then the retry gets a real answer (signed out elsewhere): login", async () => {
    useShortDelays();
    fake.current.state.networkError = new Error("offline");
    renderApp();
    await screen.findByText("No connection. Trying again…");
    fake.current.state.session = null;
    fake.current.state.networkError = null;
    expect(await screen.findByText("Login page", {}, { timeout: 3000 })).toBeInTheDocument();
    expect(screen.queryByText(/Private invoices/)).toBeNull();
  });
});

describe("what counts as no connection", () => {
  it("network failures do; refusals and other answers do not", () => {
    expect(isNetworkError(Object.assign(new Error("Failed to fetch"), { name: "AuthRetryableFetchError" }))).toBe(true);
    expect(isNetworkError(new TypeError("Failed to fetch"))).toBe(true);
    expect(isNetworkError({ message: "TypeError: Failed to fetch", code: "" })).toBe(true);
    expect(isNetworkError(new TypeError("NetworkError when attempting to fetch resource."))).toBe(true);
    expect(isNetworkError(new TypeError("Load failed"))).toBe(true);
    expect(isNetworkError(Object.assign(new Error("Failed to send a request to the Edge Function"), { name: "FunctionsFetchError" }))).toBe(true);
    expect(isNetworkError(Object.assign(new Error("Failed to fetch"), { accessDenied: true }))).toBe(false);
    expect(isNetworkError(Object.assign(new Error("invalid JWT"), { status: 401 }))).toBe(false);
    expect(isNetworkError(new Error("Your workspace membership is inactive."))).toBe(false);
    expect(isNetworkError(null)).toBe(false);
  });
});
