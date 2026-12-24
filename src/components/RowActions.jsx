import React, { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { MoreHorizontal } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuSub,
  DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";

const PHONE_QUERY = "(max-width: 767px)";

/** True on phone-width screens. Safe where matchMedia is missing (tests, old browsers). */
export function useIsPhone() {
  const [phone, setPhone] = useState(() => typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia(PHONE_QUERY).matches);
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return undefined;
    const query = window.matchMedia(PHONE_QUERY);
    const update = () => setPhone(query.matches);
    update();
    query.addEventListener?.("change", update);
    return () => query.removeEventListener?.("change", update);
  }, []);
  return phone;
}

/** Stops a click on a row's buttons or menu from also opening the row. */
export const stopRowClick = (event) => event.stopPropagation();

/** A click on the row itself (not on a button, link, input or open menu) opens it. */
export function rowOpener(open) {
  return (event) => {
    if (event.defaultPrevented) return;
    if (event.target.closest?.("a, button, input, select, textarea, label, [role='menu'], [role='menuitem'], [data-row-actions]")) return;
    open();
  };
}

const itemClass = "min-h-11 md:min-h-9 cursor-pointer";

function MenuEntry({ item }) {
  if (item.children) {
    return (
      <DropdownMenuSub>
        <DropdownMenuSubTrigger className={itemClass}>{item.icon && <item.icon aria-hidden="true" />}{item.label}</DropdownMenuSubTrigger>
        <DropdownMenuSubContent>
          {item.children.map((child) => <MenuEntry key={child.key || child.label} item={child} />)}
        </DropdownMenuSubContent>
      </DropdownMenuSub>
    );
  }
  const className = cn(itemClass, item.destructive && "text-destructive focus:bg-destructive/10 focus:text-destructive");
  const content = <>{item.icon && <item.icon aria-hidden="true" />}{item.label}</>;
  if (item.to) {
    return <DropdownMenuItem asChild className={className} disabled={item.disabled}><Link to={item.to}>{content}</Link></DropdownMenuItem>;
  }
  return <DropdownMenuItem className={className} disabled={item.disabled} onSelect={() => item.onSelect?.()}>{content}</DropdownMenuItem>;
}

/**
 * One main button and a "More actions" menu for a list row.
 * @param {string} name      What the row is, for screen readers ("INV/2026-27/0001").
 * @param {object} [main]    { label, onClick | to, icon, disabled }
 * @param {Array}  items     { label, onSelect | to, icon, destructive, disabled, separatorBefore, children }.
 *                           Leave out actions the rules do not allow (falsy entries are dropped).
 */
export default function RowActions({ name, main, items = [], className }) {
  const shown = items.filter(Boolean);
  const Icon = main?.icon;
  return (
    <div className={cn("flex items-center justify-end gap-1", className)} data-row-actions onClick={stopRowClick} onKeyDown={stopRowClick}>
      {main && (main.to ? (
        <Button asChild size="sm" variant="outline" className="h-11 md:h-9" disabled={main.disabled}>
          <Link to={main.to} aria-label={`${main.label}: ${name}`}>{Icon && <Icon className="mr-1 h-4 w-4" aria-hidden="true" />}{main.label}</Link>
        </Button>
      ) : (
        <Button size="sm" variant="outline" className="h-11 md:h-9" onClick={main.onClick} disabled={main.disabled} aria-label={`${main.label}: ${name}`}>
          {Icon && <Icon className="mr-1 h-4 w-4" aria-hidden="true" />}{main.label}
        </Button>
      ))}
      {shown.length > 0 && (
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <Button size="icon" variant="ghost" className="h-11 w-11 md:h-9 md:w-9" aria-label={`More actions for ${name}`}>
              <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
            </Button>
          </DropdownMenuTrigger>
          {/* In a portal, and it flips up near the bottom of the screen, so the table never cuts it off. */}
          <DropdownMenuContent align="end" collisionPadding={8} className="w-56">
            {shown.map((item, index) => (
              <React.Fragment key={item.key || item.label}>
                {item.separatorBefore && index > 0 && <DropdownMenuSeparator />}
                <MenuEntry item={item} />
              </React.Fragment>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  );
}
