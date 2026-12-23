import React, { useId } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { currencyCode, currencyLabel, formatCurrency } from "@/lib/format";

const round2 = (value) => Math.round((Number(value) + Number.EPSILON) * 100) / 100;

/**
 * "Exchange rate: 1 AED = ₹ [ ]" for a record in another currency, and optionally
 * "Amount received in ₹". The two fill each other in. Nothing is fetched or guessed.
 * Renders nothing when the record is in the workspace currency.
 *
 * value: { rate, base } as strings; onChange receives the next { rate, base }.
 */
export default function ExchangeRateFields({ currency, amount, value, onChange, askReceived = false, required = false }) {
  const workspace = currencyCode();
  const id = useId();
  if (!currency || currency === workspace) return null;
  const amountNumber = Number(amount) || 0;
  const symbol = currencyLabel(workspace);

  const setRate = (rate) => {
    const number = Number(rate);
    onChange({ rate, base: rate !== "" && number > 0 && amountNumber > 0 ? String(round2(amountNumber * number)) : value.base });
  };
  const setBase = (base) => {
    const number = Number(base);
    onChange({ base, rate: base !== "" && number > 0 && amountNumber > 0 ? String(Number((number / amountNumber).toFixed(6))) : value.rate });
  };
  const base = askReceived ? Number(value.base) : (Number(value.rate) > 0 ? amountNumber * Number(value.rate) : 0);

  return (
    <div className="grid gap-2 rounded-lg border border-amber-200 bg-amber-50/60 p-3 text-sm dark:border-amber-900 dark:bg-amber-950/20">
      <div className="flex flex-wrap items-center gap-2">
        <Label htmlFor={`${id}-rate`} className="whitespace-nowrap">Exchange rate: 1 {currency} = {symbol}</Label>
        <Input
          id={`${id}-rate`}
          type="number"
          min="0"
          step="any"
          inputMode="decimal"
          value={value.rate}
          onChange={(event) => setRate(event.target.value)}
          className="h-9 w-32"
          aria-describedby={`${id}-hint`}
        />
      </div>
      {askReceived && (
        <div className="flex flex-wrap items-center gap-2">
          <Label htmlFor={`${id}-base`} className="whitespace-nowrap">Amount received in {symbol}</Label>
          <Input
            id={`${id}-base`}
            type="number"
            min="0"
            step="0.01"
            inputMode="decimal"
            value={value.base}
            onChange={(event) => setBase(event.target.value)}
            className="h-9 w-40"
          />
        </div>
      )}
      <p id={`${id}-hint`} className="text-xs text-muted-foreground">
        {base > 0
          ? `Counts as ${formatCurrency(base, workspace)} in totals.`
          : required
            ? `Required before it is sent or paid. Totals in ${workspace} leave it out until a rate is added.`
            : `Optional for a draft. Totals in ${workspace} leave it out until a rate is added.`}
      </p>
    </div>
  );
}
