// Default rates for services. The rate is kept in a ServiceRate record (admin-only,
// migration 20270109000000_recurring_and_service_rates.sql), one per service, with
// the service's id as its id. The unit stays on the Service, which staff can read.
// Older services kept their amount on the Service (default_amount): it is used
// until a rate is saved, and saving a rate moves it out of the Service.
import { db } from "@/lib/dataClient";
import { currencyCode } from "@/lib/format";
import { readService } from "@/lib/recordFields";

const number = (value) => (value === null || value === undefined || value === "" || !Number.isFinite(Number(value)) ? null : Number(value));

/** { [serviceId]: rate } from the ServiceRate records. */
export async function loadServiceRates() {
  const rows = await db.entities.ServiceRate.list("-created_date", 1000);
  return Object.fromEntries((rows || []).map((row) => [row.service_id || row.id, number(row.rate)]));
}

/** Save (or clear, with null) a service's default rate. */
export async function saveServiceRate(serviceId, rate) {
  const data = { service_id: serviceId, rate: number(rate) };
  const existing = await db.entities.ServiceRate.get(serviceId);
  return existing ? db.entities.ServiceRate.update(serviceId, data) : db.entities.ServiceRate.create({ id: serviceId, ...data });
}

/** The service's default rate in the workspace currency, or null. */
export function rateFor(service, rates = {}) {
  if (service?.id && rates[service.id] !== undefined && rates[service.id] !== null) return rates[service.id];
  return number(readService(service || {}).default_amount);
}

/**
 * The line a picked service adds. The rate is in the workspace currency, so an
 * item in another currency gets no rate: `rateLeftOut` says so.
 */
export function itemFromService(service, rates = {}, currency = currencyCode()) {
  const rate = rateFor(service, rates);
  const sameCurrency = !currency || currency === currencyCode();
  return {
    item: {
      description: service.name || "",
      unit: service.default_unit || (readService(service).pricing_type === "hourly" ? "hour" : ""),
      quantity: 1,
      rate: sameCurrency && rate !== null ? rate : "",
    },
    rateLeftOut: !sameCurrency && rate !== null,
  };
}
