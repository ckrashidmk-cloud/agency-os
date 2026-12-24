import React, { useEffect, useState } from "react";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { db } from "@/lib/dataClient";
import { currencyCode, formatCurrency } from "@/lib/format";
import { readService } from "@/lib/recordFields";
import { itemFromService, loadServiceRates, rateFor } from "@/lib/serviceRates";

/** Put a picked item in place of an empty last row, or add it. */
export function addOrFill(items, item, blank) {
  const last = items[items.length - 1];
  const empty = last && !String(last.description || "").trim() && !(Number(last.rate) > 0);
  const next = { ...blank, ...item };
  return empty ? [...items.slice(0, -1), next] : [...items, next];
}

/**
 * "Add from services": adds the service's name, unit and default rate as an item.
 * A rate is in the workspace currency, so items in another currency get none.
 */
export default function ServicePicker({ currency = currencyCode(), onPick, disabled = false }) {
  const [services, setServices] = useState(null);
  const [rates, setRates] = useState({});
  const [note, setNote] = useState("");
  const [value, setValue] = useState("");

  useEffect(() => {
    let active = true;
    db.entities.Service.list("name", 500)
      .then((rows) => { if (active) setServices((rows || []).map(readService).filter((service) => service.is_active !== false)); })
      .catch((error) => { console.error("Services load failed:", error); if (active) setServices([]); });
    // Before the database update, there are no ServiceRate records: older amounts still show.
    loadServiceRates().then((next) => { if (active) setRates(next); }).catch(() => {});
    return () => { active = false; };
  }, []);

  if (!services?.length) return null;
  const pick = (id) => {
    const service = services.find((item) => item.id === id);
    if (!service) return;
    const { item, rateLeftOut } = itemFromService(service, rates, currency);
    onPick(item);
    setNote(rateLeftOut ? `Its rate is in ${currencyCode()}. Type the rate in ${currency}.` : "");
    setValue("");
  };
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Select value={value} onValueChange={pick} disabled={disabled}>
        <SelectTrigger className="h-9 w-auto min-w-[11rem]" aria-label="Add from services"><SelectValue placeholder="Add from services" /></SelectTrigger>
        <SelectContent>
          {services.map((service) => {
            const rate = rateFor(service, rates);
            return (
              <SelectItem key={service.id} value={service.id}>
                {service.name}{rate !== null ? ` · ${formatCurrency(rate, currencyCode())}${service.default_unit ? ` / ${service.default_unit}` : ""}` : ""}
              </SelectItem>
            );
          })}
        </SelectContent>
      </Select>
      {note && <p className="text-xs text-amber-700 dark:text-amber-400" role="status">{note}</p>}
    </div>
  );
}
