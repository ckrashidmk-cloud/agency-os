// Coming back to the tab (Supabase sends SIGNED_IN again) or an hourly
// TOKEN_REFRESHED must not close an open form or lose what was typed. Signing
// out, a deactivated account, a changed role and a different person still take
// effect at once; a lost connection keeps the form and tries again.
import React, { useRef, useState } from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";

const fake = vi.hoisted(() => ({ current: null }));
const page = vi.hoisted(() => ({ form: "task", mounts: 0 }));

vi.mock("@/lib/supabaseClient", async () => {
  const { createFakeSupabase } = await import("@/test/fakeSupabase");
  fake.current = createFakeSupabase();
  return { supabase: fake.current.client, requireSupabase: () => fake.current.client, isSupabaseConfigured: true, isDevelopmentAuthBypass: false };
});
vi.mock("@/lib/dataClient", () => {
  const store = {
    "Invoice:inv-1": { id: "inv-1", invoice_type: "invoice", status: "draft", client_id: "c1", currency: "INR", issue_date: "2026-12-01", items: [{ description: "Logo design", quantity: 1, rate: 5000 }] },
  };
  const entity = (name) => ({
    get: async (id) => store[`${name}:${id}`] || null,
    list: async () => Object.entries(store).filter(([key]) => key.startsWith(`${name}:`)).map(([, value]) => value),
    filter: async () => ({ items: [] }),
    create: async (data) => data,
    update: async (id, patch) => ({ id, ...patch }),
  });
  return { db: { entities: new Proxy({}, { get: (_t, name) => entity(String(name)) }) } };
});
vi.mock("@/hooks/useLookups", () => {
  const clients = [{ id: "c1", company_name: "Kochi Foods" }];
  const projects = [{ id: "p1", name: "Website", client_id: "c1" }];
  return { useLookups: () => ({ clients, clientMap: { c1: clients[0] }, users: [], projects, userMap: {}, projectMap: { p1: projects[0] }, services: [], loaded: true }) };
});
vi.mock("@/lib/privateSettingsService", () => ({ privateSettingsService: { load: async () => ({ available: true, bank: null }) } }));
const toast = vi.hoisted(() => ({ fn: () => {} }));
vi.mock("@/components/ui/use-toast", () => ({ useToast: () => ({ toast: toast.fn }) }));

import { AuthProvider, useAuth } from "@/lib/AuthContext";
import { WorkspaceSettingsProvider } from "@/lib/WorkspaceSettingsContext";
import ProtectedRoute from "@/components/ProtectedRoute";
import { AdminRoute, FeatureRoute, StaffRoute } from "@/components/WorkspaceRouteGuard";
import TaskDialog from "@/components/tasks/TaskDialog";
import ClientDialog from "@/components/clients/ClientDialog";
import ExpenseDialog from "@/components/expenses/ExpenseDialog";
import PostDialog from "@/components/content/PostDialog";
import InvoiceEditor from "@/pages/InvoiceEditor";
import TimeEntryDialog from "@/components/time/TimeEntryDialog";

const TYPED = "Typed, then away";
// Each test opens a large form and types into it: slow when the whole suite runs at once.
vi.setConfig({ testTimeout: 45000 });
const FORMS = {
  task: { field: () => screen.getByLabelText("Task title *"), render: (copy) => <TaskDialog open onOpenChange={() => {}} task={copy({ id: "t1", title: "Old title", project_id: "p1" })} projects={copy([{ id: "p1", name: "Website", client_id: "c1" }])} clients={copy([{ id: "c1", company_name: "Kochi Foods" }])} onSave={async () => {}} /> },
  client: { field: () => screen.getByPlaceholderText("Kochi Foods Pvt Ltd"), render: (copy) => <ClientDialog open onOpenChange={() => {}} client={copy({ id: "c1", company_name: "Kochi Foods" })} onSave={async () => {}} /> },
  expense: { field: () => screen.getByPlaceholderText("AWS hosting — October"), render: (copy) => <ExpenseDialog open onOpenChange={() => {}} expense={copy({ id: "e1", description: "Hosting", amount: 2500, category: "software", date_incurred: "2026-12-01" })} projects={copy([{ id: "p1", name: "Website" }])} onSave={async () => {}} /> },
  time: { field: () => screen.getByLabelText("Note"), render: (copy) => <TimeEntryDialog open onOpenChange={() => {}} log={copy({ id: "l1", task_id: "t1", user_id: "u1", date: "2026-12-20", start_time: "2026-12-20T03:30:00Z", end_time: "2026-12-20T04:30:00Z", duration_minutes: 60, description: "Logo draft" })} tasks={copy([{ id: "t1", title: "Logo" }])} users={copy([{ id: "u1", full_name: "Asha" }])} isAdmin currentUser={{ id: "u1", full_name: "Asha" }} /> },
  post: { field: () => screen.getByPlaceholderText("Post title"), render: (copy) => <PostDialog open onOpenChange={() => {}} post={copy({ id: "s1", title: "Diwali post", client_id: "c1", status: "draft" })} clientId="c1" clients={copy([{ id: "c1", company_name: "Kochi Foods" }])} isAdmin currentUserId="u1" onSave={async () => {}} /> },
};

/** A page with one form open. "Reload lists" hands the form new copies of the same records. */
function FormPage() {
  const { user } = useAuth();
  const mounted = useRef(false);
  if (!mounted.current) { mounted.current = true; page.mounts += 1; }
  const [version, setVersion] = useState(0);
  const copy = (value) => JSON.parse(JSON.stringify(value));
  return (
    <div>
      <p>Signed in as {user?.full_name}</p>
      <button type="button" onClick={() => setVersion(version + 1)}>Reload lists</button>
      {FORMS[page.form].render(copy)}
    </div>
  );
}

const renderApp = (path = "/form") => render(
  <AuthProvider>
    <WorkspaceSettingsProvider>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route element={<ProtectedRoute unauthenticatedElement={<p>Login page</p>} />}>
            <Route element={<StaffRoute />}>
              <Route path="/" element={<p>Home page</p>} />
              <Route path="/form" element={<FeatureRoute feature="tasks"><FormPage /></FeatureRoute>} />
              <Route path="/admin-form" element={<AdminRoute><FeatureRoute feature="financials"><FormPage /></FeatureRoute></AdminRoute>} />
              <Route path="/invoices/:id" element={<AdminRoute><FeatureRoute feature="invoices"><InvoiceEditor /></FeatureRoute></AdminRoute>} />
            </Route>
          </Route>
        </Routes>
      </MemoryRouter>
    </WorkspaceSettingsProvider>
  </AuthProvider>,
);

/** Send an auth event and wait for the check it starts to finish. */
async function send(event) {
  const before = fake.current.state.calls.getUser;
  await act(async () => { fake.current.emit(event); });
  await waitFor(() => expect(fake.current.state.calls.getUser).toBeGreaterThan(before));
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
}

async function openAndType(form) {
  page.form = form;
  const user = userEvent.setup();
  renderApp();
  // Wait until the form has filled in its record, as a person would.
  const field = await waitFor(() => {
    const element = FORMS[form].field();
    expect(element.value).not.toBe("");
    return element;
  }, { timeout: 12000 });
  await user.clear(field);
  await user.type(field, TYPED);
  return user;
}

beforeEach(() => {
  window.__AGENCY_OS_SETTINGS__ = { default_currency: "INR", timezone: "Asia/Kolkata" };
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const { state } = fake.current;
  state.session = { user: { id: "u1" } };
  state.authUser = { id: "u1", email: "asha@example.com", email_confirmed_at: "2026-01-01", app_metadata: { provider: "email" } };
  state.profile = { id: "u1", email: "asha@example.com", full_name: "Asha", role: "admin", status: "active", department: "", client_record_id: null, customer_owner: false };
  state.account = { username: "asha", display_name: "Asha", avatar_url: "" };
  state.networkError = null;
  state.listeners = [];
  fake.current.resetCalls();
  page.mounts = 0;
});

describe("coming back to the tab keeps the open form", () => {
  for (const form of ["task", "client", "expense", "post", "time"]) {
    it(`${form} form: SIGNED_IN, TOKEN_REFRESHED and reloaded lists keep the dialog open with the text`, async () => {
      const user = await openAndType(form);
      await send("SIGNED_IN");
      await send("TOKEN_REFRESHED");
      // Behind the open dialog, so pressed directly.
      await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Reload lists", hidden: true })); });
      void user;
      expect(screen.getByRole("dialog")).toBeInTheDocument();
      expect(FORMS[form].field()).toHaveValue(TYPED);
      expect(page.mounts).toBe(1);
    });
  }

  it("invoice editor: unsaved typing stays after SIGNED_IN and TOKEN_REFRESHED", async () => {
    const user = userEvent.setup();
    renderApp("/invoices/inv-1");
    const description = await screen.findByDisplayValue("Logo design", {}, { timeout: 12000 });
    await user.clear(description);
    await user.type(description, TYPED);
    await send("SIGNED_IN");
    await send("TOKEN_REFRESHED");
    expect(screen.getByDisplayValue(TYPED)).toBeInTheDocument();
  });

  it("the page is never swapped for a loading message during the background check", async () => {
    await openAndType("task");
    const seen = [];
    const watch = setInterval(() => seen.push(Boolean(screen.queryByRole("status", { name: "" }) && screen.queryByText(/Verifying|Loading workspace settings/))), 1);
    await send("SIGNED_IN");
    clearInterval(watch);
    expect(seen).not.toContain(true);
  });
});

describe("security still takes effect at once", () => {
  it("signing out closes the page", async () => {
    await openAndType("task");
    await act(async () => { await fake.current.client.auth.signOut(); });
    expect(await screen.findByText("Login page")).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("a deactivated account is removed on the next check", async () => {
    await openAndType("task");
    fake.current.state.profile = { ...fake.current.state.profile, status: "inactive" };
    await act(async () => { fake.current.emit("SIGNED_IN"); });
    expect(await screen.findByText("Login page")).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("a changed role applies: an admin page sends a person who is now staff away", async () => {
    page.form = "expense";
    renderApp("/admin-form");
    await screen.findByText("Signed in as Asha", {}, { timeout: 12000 });
    fake.current.state.profile = { ...fake.current.state.profile, role: "user" };
    await send("SIGNED_IN");
    expect(await screen.findByText("Home page")).toBeInTheDocument();
  });

  it("a different person signing in reloads everything", async () => {
    await openAndType("task");
    const { state } = fake.current;
    state.session = { user: { id: "u2" } };
    state.authUser = { ...state.authUser, id: "u2", email: "ravi@example.com" };
    state.profile = { ...state.profile, id: "u2", email: "ravi@example.com", full_name: "Ravi", role: "user" };
    state.account = { username: "ravi", display_name: "Ravi", avatar_url: "" };
    const settingsBefore = state.calls.workspaceSettings;
    await act(async () => { fake.current.emit("SIGNED_IN"); });
    expect(await screen.findByText("Signed in as Ravi", {}, { timeout: 12000 })).toBeInTheDocument();
    expect(page.mounts).toBe(2);
    expect(screen.getByLabelText("Task title *")).toHaveValue("Old title");
    expect(state.calls.workspaceSettings).toBeGreaterThan(settingsBefore);
  });

  it("a lost connection during the background check keeps the form, then tries again", async () => {
    await openAndType("task");
    fake.current.state.networkError = new Error("offline");
    await send("SIGNED_IN");
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.getByLabelText("Task title *")).toHaveValue(TYPED);
    expect(screen.queryByText("Login page")).toBeNull();
    // Back online: it checks again at once and still keeps the form.
    fake.current.state.networkError = null;
    const before = fake.current.state.calls.getUser;
    await act(async () => { window.dispatchEvent(new Event("online")); });
    await waitFor(() => expect(fake.current.state.calls.getUser).toBeGreaterThan(before));
    expect(screen.getByLabelText("Task title *")).toHaveValue(TYPED);
    expect(page.mounts).toBe(1);
  });
});

describe("server calls", () => {
  it("first load checks once (5 calls, was 10); coming back to the tab makes 4 and no settings reload (was 5)", async () => {
    page.form = "task";
    renderApp();
    await screen.findByText("Signed in as Asha", {}, { timeout: 12000 });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    expect(fake.current.state.calls).toEqual({ getUser: 1, authSettings: 1, agency_profiles: 1, user_account_profiles: 1, workspaceSettings: 1 });
    fake.current.resetCalls();
    await send("SIGNED_IN");
    expect(fake.current.state.calls).toEqual({ getUser: 1, authSettings: 1, agency_profiles: 1, user_account_profiles: 1, workspaceSettings: 0 });
  });
});

describe("someone else changed the same field", () => {
  it("the form stays open with what was typed, and says so", async () => {
    const { ChangedElsewhereError } = await vi.importActual("@/lib/dataClient");
    const said = [];
    toast.fn = (message) => said.push(message);
    const user = userEvent.setup();
    render(<AuthProvider><WorkspaceSettingsProvider><ExpenseDialog open onOpenChange={() => {}} expense={{ id: "e1", description: "Hosting", amount: 2500, category: "software", date_incurred: "2026-12-01" }} projects={[]} onSave={async () => { throw new ChangedElsewhereError(["description"], {}); }} /></WorkspaceSettingsProvider></AuthProvider>);
    const field = screen.getByPlaceholderText("AWS hosting — October");
    await user.clear(field);
    await user.type(field, TYPED);
    await user.click(screen.getByRole("button", { name: /save/i }));
    await waitFor(() => expect(said.at(-1)?.description).toMatch(/This was changed by someone else/));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.getByPlaceholderText("AWS hosting — October")).toHaveValue(TYPED);
    toast.fn = () => {};
  });
});
