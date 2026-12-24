import React from "react";
import { formatCurrency, formatDate } from "@/lib/format";
import { monthLabel, unlinkedPayrollExpenses } from "@/lib/payroll";

export const NEW_EXPENSE = "__new__";

/**
 * Payroll expenses already logged in a month and not linked yet: choose one to
 * link instead of making a second expense. Shows nothing when there are none.
 */
export default function ExpenseLinkChoice({ expenses = [], month, value, onChange, currency, what = "this payment", name = "payroll-expense" }) {
  const candidates = unlinkedPayrollExpenses(expenses, month);
  if (!candidates.length) return null;
  const options = [
    { id: NEW_EXPENSE, label: `Make a new Payroll expense for ${what}` },
    ...candidates.map((expense) => ({ id: expense.id, label: `Link: ${expense.description || "Payroll expense"} · ${formatCurrency(expense.amount, expense.currency || currency)} · ${formatDate(expense.date_incurred)}` })),
  ];
  return (
    <fieldset className="mt-4 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm dark:border-amber-800 dark:bg-amber-950/30">
      <legend className="px-1 font-medium">Payroll expenses already logged in {monthLabel(month)}</legend>
      <p className="mb-2 text-xs text-amber-900 dark:text-amber-200">If one of these is {what}, link it, so it is not counted twice.</p>
      <div className="space-y-1">
        {options.map((option) => (
          <label key={option.id} className="flex min-h-11 cursor-pointer items-center gap-2 md:min-h-8">
            <input type="radio" name={name} value={option.id} checked={value === option.id} onChange={() => onChange(option.id)} />
            <span>{option.label}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}
