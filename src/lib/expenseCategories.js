// Added categories are a shared list in the workspace settings (sharedLists.js).
export const DEFAULT_EXPENSE_CATEGORIES = [
  { value: "software", label: "Software & Subscriptions" },
  { value: "ad_spend", label: "Advertising & Marketing" },
  { value: "office_supplies", label: "Office Supplies" },
  { value: "travel", label: "Travel" },
  { value: "meals_entertainment", label: "Meals & Entertainment" },
  { value: "utilities", label: "Utilities & Internet" },
  { value: "equipment", label: "Equipment" },
  { value: "contractors", label: "Contractors & Freelancers" },
  { value: "payroll", label: "Payroll & Benefits" },
  { value: "professional_services", label: "Professional Services" },
  { value: "rent", label: "Rent & Facilities" },
  { value: "insurance", label: "Insurance" },
  { value: "taxes_fees", label: "Taxes & Fees" },
  { value: "training", label: "Training & Education" },
  { value: "shipping", label: "Shipping & Delivery" },
  { value: "maintenance", label: "Repairs & Maintenance" },
  { value: "other", label: "Other" },
];

export function formatExpenseCategory(category) {
  const predefined = DEFAULT_EXPENSE_CATEGORIES.find((item) => item.value === category);
  if (predefined) return predefined.label;
  return (category || "other")
    .replace(/[_-]+/g, " ")
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}
