import { parseIsoDateParts } from "@/components/ui/date-picker";

type CalendarField = "date" | "review";

function matchesPage(path: string, field: CalendarField) {
  const route = path.replace(/^#\/?/, "").replace(/\/+$/, "");
  return field === "date" ? route === "ledger" : !route || route === "overview" || route === "today";
}

/** Links identify a period in the active local ledger. Never include an entry or account. */
export function readCalendarLink(field: CalendarField, cutoff = "", hash = typeof location === "undefined" ? "" : location.hash) {
  const [path, query] = hash.split("?");
  if (!matchesPage(path ?? "", field)) return null;
  const value = new URLSearchParams(query).get(field)?.trim();
  if (!value || (cutoff && value > cutoff)) return null;
  return parseIsoDateParts(field === "review" ? value + "-01" : value) ? value : null;
}

// Keep normal navigation history intact while paging through the same statement.
export function replaceCalendarLink(field: CalendarField, value: string | null) {
  const [path, query] = location.hash.split("?");
  if (!matchesPage(path ?? "", field)) return;
  const params = new URLSearchParams(query);
  if (params.get(field) === value) return;
  if (value) params.set(field, value);
  else params.delete(field);
  history.replaceState(history.state, "", (path || "#/overview") + (params.size ? "?" + params : ""));
}
