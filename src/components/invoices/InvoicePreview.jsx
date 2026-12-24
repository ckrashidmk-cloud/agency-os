import React from "react";
import { formatCurrency, formatDate } from "@/lib/format";

/**
 * The invoice as it will print, from invoiceDocument(). Always on white, like
 * paper, in light and dark mode. A draft shows a light DRAFT watermark only.
 */
export default function InvoicePreview({ model, logoUrl = "" }) {
  const money = (value) => formatCurrency(value, model.currency);
  const quantity = (line) => `${line.quantity}${line.unit ? ` ${line.unit}` : ""}`;
  return (
    <section aria-label="Invoice preview" className="relative overflow-hidden rounded-xl border bg-white p-5 text-[13px] leading-relaxed text-slate-900 shadow-sm sm:p-7">
      {model.watermark && (
        <span aria-hidden="true" className="pointer-events-none absolute inset-0 flex select-none items-center justify-center text-7xl font-bold tracking-widest text-slate-900/[0.06] [transform:rotate(-30deg)]">
          {model.watermark}
        </span>
      )}
      <div className="relative">
        <header className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 max-w-[60%]">
            {logoUrl && <img src={logoUrl} alt="" className="mb-2 max-h-12 max-w-[160px] object-contain" />}
            <p className="break-words text-base font-semibold">{model.seller.name}</p>
            {model.seller.lines.map((line) => <p key={line} className="whitespace-pre-line break-words text-slate-600">{line}</p>)}
            {model.seller.taxIds.map((id) => <p key={id.label} className="text-slate-600">{id.label}: {id.value}</p>)}
          </div>
          <div className="text-right">
            <p className="text-lg font-bold tracking-wide">{model.title}</p>
            <dl className="mt-1 text-slate-600">
              {model.meta.map((item) => (
                <div key={item.label}><dt className="inline">{item.label}: </dt><dd className="inline">{item.date ? formatDate(item.value) : item.value}</dd></div>
              ))}
            </dl>
          </div>
        </header>

        <div className="mt-5">
          <p className="font-semibold">Bill to</p>
          {model.buyer.name ? <p className="break-words font-medium">{model.buyer.name}</p> : <p className="text-slate-500">No client chosen yet</p>}
          {model.buyer.lines.map((line) => <p key={line} className="whitespace-pre-line break-words text-slate-600">{line}</p>)}
          {model.buyer.taxId && <p className="text-slate-600">{model.buyer.taxId.label}: {model.buyer.taxId.value}</p>}
        </div>

        <div className="mt-5 overflow-x-auto">
          <table className="w-full min-w-[420px] border-collapse">
            <thead>
              <tr className="border-b border-slate-300 text-left text-xs font-semibold">
                <th className="py-1.5 pr-2">#</th>
                <th className="py-1.5 pr-2">Description</th>
                {model.showHsn && <th className="py-1.5 pr-2">HSN/SAC</th>}
                <th className="py-1.5 pr-2 text-right">Qty</th>
                <th className="py-1.5 pr-2 text-right">Rate</th>
                <th className="py-1.5 text-right">Amount</th>
              </tr>
            </thead>
            <tbody>
              {model.lines.map((line, index) => (
                <tr key={index} className="border-b border-slate-100 align-top">
                  <td className="py-1.5 pr-2 text-slate-500">{index + 1}</td>
                  <td className="whitespace-pre-line break-words py-1.5 pr-2">{line.description || <span className="text-slate-400">No description</span>}</td>
                  {model.showHsn && <td className="py-1.5 pr-2">{line.hsn}</td>}
                  <td className="whitespace-nowrap py-1.5 pr-2 text-right">{quantity(line)}</td>
                  <td className="whitespace-nowrap py-1.5 pr-2 text-right">{money(line.rate)}</td>
                  <td className="whitespace-nowrap py-1.5 text-right">{money(line.amount)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <dl className="ml-auto mt-3 w-full max-w-xs">
          {model.rows.map((row) => (
            <div key={row.label} className={`flex justify-between gap-4 py-0.5 ${row.strong ? "border-t border-slate-200 pt-1 text-sm font-semibold" : ""}`}>
              <dt>{row.label}</dt>
              <dd className="whitespace-nowrap">{money(row.amount)}</dd>
            </div>
          ))}
        </dl>

        <p className="mt-3"><span className="font-semibold">Amount in words: </span>{model.amountWords}</p>
        {model.schedule?.length > 0 && (
          <div className="mt-3">
            <p className="font-semibold">Payment schedule</p>
            <ul className="text-slate-700">
              {model.schedule.map((part, index) => (
                <li key={index}>{[part.label, money(part.amount), part.due_date ? `due ${formatDate(part.due_date)}` : ""].filter(Boolean).join(" · ")}</li>
              ))}
            </ul>
          </div>
        )}
        {[["Payment terms", model.paymentTerms], ["Notes", model.notes], ["Terms", model.terms]].filter(([, text]) => text).map(([title, text]) => (
          <div key={title} className="mt-3">
            <p className="font-semibold">{title}</p>
            <p className="whitespace-pre-line break-words text-slate-700">{text}</p>
          </div>
        ))}
        {model.banks.length > 0 && (
          <div className="mt-3">
            <p className="font-semibold">Payment details</p>
            {model.banks.map((block) => (
              <div key={block.title} className="mt-1">
                {model.banks.length > 1 && <p className="font-medium">{block.title}</p>}
                {block.lines.map((line) => <p key={line.label} className="text-slate-700">{line.label}: {line.value}</p>)}
              </div>
            ))}
          </div>
        )}
        <div className="mt-8 text-right text-slate-700">
          <p>{model.signature}</p>
          <div className="ml-auto mt-8 w-44 border-t border-slate-400" />
          <p className="mt-1">Authorised signatory</p>
        </div>
      </div>
    </section>
  );
}
