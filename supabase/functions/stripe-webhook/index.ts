import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const encoder = new TextEncoder();

async function verifyStripeSignature(body: string, signature: string, secret: string) {
  const entries = signature.split(",").map((item) => item.split("=", 2));
  const timestamp = entries.find(([key]) => key === "t")?.[1];
  const signatures = entries.filter(([key]) => key === "v1").map(([, value]) => value);
  if (!timestamp || !signatures.length || Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) return null;

  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const digest = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(`${timestamp}.${body}`)));
  const expected = [...digest].map((value) => value.toString(16).padStart(2, "0")).join("");
  const verified = signatures.some((value) => {
    if (value.length !== expected.length) return false;
    let difference = 0;
    for (let index = 0; index < expected.length; index += 1) difference |= expected.charCodeAt(index) ^ value.charCodeAt(index);
    return difference === 0;
  });
  if (!verified) return null;
  return JSON.parse(body);
}

// The payment date in the workspace's timezone (Settings > Region and currency,
// Asia/Kolkata by default). The UTC date is still yesterday in India until 05:30.
async function workspaceToday(service: ReturnType<typeof createClient>) {
  const { data } = await service
    .from("agency_records").select("payload").eq("entity", "WorkspaceSettings").limit(1).maybeSingle();
  const timezone = String(data?.payload?.timezone || "").trim() || "Asia/Kolkata";
  const read = (timeZone: string) => {
    const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" })
      .formatToParts(new Date()).map(({ type, value }) => [type, value]));
    return `${parts.year}-${parts.month}-${parts.day}`;
  };
  try {
    return read(timezone);
  } catch {
    return read("Asia/Kolkata");
  }
}

Deno.serve(async (request) => {
  if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });
  const secret = Deno.env.get("STRIPE_WEBHOOK_SECRET");
  const url = Deno.env.get("SUPABASE_URL");
  const serviceRole = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!secret || !url || !serviceRole) return Response.json({ error: "Stripe webhook configuration is incomplete." }, { status: 503 });

  const body = await request.text();
  const signature = request.headers.get("stripe-signature") || "";
  const event = await verifyStripeSignature(body, signature, secret);
  if (!event) return Response.json({ error: "Invalid Stripe signature." }, { status: 400 });

  const service = createClient(url, serviceRole, { auth: { persistSession: false, autoRefreshToken: false } });
  const { error: eventError } = await service.from("stripe_webhook_events").insert({ id: event.id }).select("id").single();
  if (eventError?.code === "23505") return Response.json({ received: true, duplicate: true });
  if (eventError) return Response.json({ error: "Could not record webhook event." }, { status: 500 });

  // If recording fails, forget the event so Stripe's retry is processed, not skipped as a duplicate.
  const fail = async (message: string) => {
    await service.from("stripe_webhook_events").delete().eq("id", event.id);
    return Response.json({ error: message }, { status: 500 });
  };

  if (["checkout.session.completed", "checkout.session.async_payment_succeeded"].includes(event.type)) {
    const session = event.data?.object;
    const invoiceId = session?.client_reference_id || session?.metadata?.invoice_id;
    if (invoiceId && session?.payment_status === "paid") {
      const { data: invoiceRow, error: loadError } = await service
        .from("agency_records").select("payload").eq("entity", "Invoice").eq("record_id", invoiceId).maybeSingle();
      if (loadError) return fail("Could not load the invoice for the payment event.");
      if (invoiceRow) {
        // A Stripe payment is recorded as a Card payment (an Income record linked to the
        // invoice). Its id comes from the checkout session, so the same payment can never
        // be recorded twice, even when the completed and async events both arrive.
        // The database then marks the invoice paid once nothing is owed.
        const invoice = invoiceRow.payload || {};
        const amount = Math.round(Number(session.amount_total || 0)) / 100;
        const paymentDate = await workspaceToday(service);
        const { data: receiptNumber, error: numberError } = await service.rpc("next_receipt_number", { prefix: "RCT", payment_date: paymentDate });
        if (numberError) console.error("Receipt number failed:", numberError.code);
        const recordId = `stripe-${session.id}`;
        const payload = {
          id: recordId,
          invoice_id: invoiceId,
          client_id: invoice.client_id || null,
          source: "invoice_payment",
          amount,
          tds_amount: 0,
          date_received: paymentDate,
          payment_type: "final",
          method: "card",
          reference: String(session.payment_intent || session.id),
          note: "Paid online with Stripe",
          currency: invoice.currency || String(session.currency || "").toUpperCase() || null,
          stripe_session_id: session.id,
          ...(receiptNumber ? { receipt_number: receiptNumber } : {}),
          created_date: new Date().toISOString(),
        };
        const { error: insertError } = await service.from("agency_records").insert({ entity: "Income", record_id: recordId, payload });
        if (insertError?.code === "23505") return Response.json({ received: true, duplicate: true });
        if (insertError?.code === "23514") {
          // More than the balance: the database refused it. Record nothing, and say so in the logs.
          console.error("Stripe payment is more than the invoice balance:", invoiceId);
          return Response.json({ received: true, refused: "more than the balance" });
        }
        if (insertError) return fail("Could not record the payment.");
      }
    }
  }
  return Response.json({ received: true });
});
