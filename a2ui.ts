// A2UI v1.0 surfaces for the registration form and location search, built from the Basic Catalog.
// Each tool result carries complete surfaces: createSurface, updateComponents, updateDataModel.
import { randomUUID } from "node:crypto";
import { DIETARY, TICKETS, type FormValues, type Step } from "./form.js";
import { locationLabel, searchLocations } from "./locations.js";

// The A2UI MCP extension: its capability and `_meta` key, and the media type of its resources.
export const A2UI_EXTENSION_ID = "org.a2ui/ui";
export const A2UI_MIME_TYPE = "application/a2ui+json";
export const A2UI_URI = "a2ui://registration/form";
export const A2UI_LOCATIONS_URI = "a2ui://registration/locations";
export const A2UI_VERSION = "1.0";
export const CATALOG_ID = "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json";

// Sent to the server as tool calls.
export const A2UI_ACTIONS = ["next", "back", "submit", "restart"] as const;
export type A2uiActionName = (typeof A2UI_ACTIONS)[number];

// Handled by the view without a server call: the search button and a chosen result.
export const A2UI_VIEW_ACTIONS = ["search_locations", "choose_location"] as const;

type Component = { id: string; component: string } & Record<string, unknown>;
type Message = { version: typeof A2UI_VERSION } & Record<string, unknown>;

const STEPS = ["About you", "Your ticket", "Review"] as const;
const TICKET_HINTS: Record<string, string> = { standard: "General admission", vip: "Reserved seating", student: "Valid student ID" };

// v1.0 bindings are JSON objects with an "@path" key.
const bind = (path: string) => ({ "@path": path });

const text = (id: string, value: string, variant?: "caption"): Component => ({
  id,
  component: "Text",
  text: value,
  ...(variant ? { variant } : {}),
});

// v1.0 Text variants are only caption and body, so headings are Markdown.
const heading = (id: string, value: string, level: 2 | 3): Component => ({
  id,
  component: "Text",
  text: `${"#".repeat(level)} ${value}`,
});

// Every button sends the whole form from the data model, so the server keeps no draft.
const FORM_CONTEXT = {
  name: bind("/name"),
  email: bind("/email"),
  location: bind("/location"),
  ticket: bind("/ticket"),
  date: bind("/date"),
  dietary: bind("/dietary"),
  newsletter: bind("/newsletter"),
  confirmed: bind("/confirmed"),
};

function button(id: string, label: string, action: A2uiActionName, step?: Step, primary = false): Component[] {
  return [
    {
      id,
      component: "Button",
      child: `${id}_label`,
      ...(primary ? { variant: "primary" } : {}),
      action: {
        event: {
          name: action,
          context: action === "restart" ? {} : { ...FORM_CONTEXT, ...(step ? { step } : {}) },
        },
      },
    },
    text(`${id}_label`, label),
  ];
}

function column(id: string, children: string[]): Component {
  return { id, component: "Column", children };
}

function stepHeader(step: Step, title: string, lede?: string): Component[] {
  const parts = [text("progress", `Step ${step} of 3 · ${STEPS[step - 1]}`, "caption"), heading("title", title, 2)];
  if (lede) parts.push(text("lede", lede));
  return parts;
}

function errorText(error?: string): Component[] {
  return error ? [text("error", `Error: ${error}`)] : [];
}

function actions(buttons: Component[][]): Component[] {
  const ids = buttons.map((parts) => parts[0].id);
  return [{ id: "actions", component: "Row", justify: "end", children: ids }, ...buttons.flat()];
}

function body(parts: Component[]): Component[] {
  const top = parts.filter((part) => !isNested(part, parts));
  return [{ id: "root", component: "Card", child: "body" }, column("body", top.map((part) => part.id)), ...parts];
}

// A component is nested when another component in the list references it as a child.
function isNested(part: Component, parts: Component[]): boolean {
  return parts.some((other) => {
    if (other === part) return false;
    if (other.child === part.id) return true;
    return Array.isArray(other.children) && other.children.includes(part.id);
  });
}

// Step 1 finds a location through a search: the query is typed, the search button asks the
// server for matches, and a chosen match sets /location and /locationText in the data model.
function locationSearch(): Component[] {
  return [
    { id: "location_query", component: "TextField", label: "Search for a location", value: bind("/locationQuery") },
    {
      id: "location_search",
      component: "Button",
      child: "location_search_label",
      action: { event: { name: "search_locations", context: { query: bind("/locationQuery") } } },
    },
    text("location_search_label", "Search locations"),
    { id: "location_text", component: "Text", text: bind("/locationText") },
  ];
}

function stepComponents(step: Step | "done", form: FormValues, extras: { error?: string; reference?: string }): Component[] {
  const { error, reference } = extras;

  if (step === "done") {
    return body([
      text("eyebrow", "Registration complete", "caption"),
      heading("title", "You're registered", 2),
      heading("reference", reference ?? "", 3),
      text("who", `${form.name} · ${form.email}`),
      text("what", `${locationLabel(form.location)} · ${optionLabel(TICKETS, form.ticket[0] ?? "")} · ${form.date}`),
      ...actions([button("restart", "Register someone else", "restart", undefined, true)]),
    ]);
  }

  if (step === 1) {
    return body([
      ...stepHeader(1, "About you", "We'll use this to send the confirmation."),
      { id: "name", component: "TextField", label: "Full name", value: bind("/name") },
      { id: "email", component: "TextField", label: "Email", value: bind("/email") },
      ...locationSearch(),
      ...errorText(error),
      ...actions([button("next", "Next", "next", 1, true)]),
    ]);
  }

  if (step === 2) {
    return body([
      ...stepHeader(2, "Your ticket"),
      {
        id: "ticket",
        component: "ChoicePicker",
        label: "Ticket type",
        variant: "mutuallyExclusive",
        options: TICKETS.map((option) => ({ label: `${option.label} · ${TICKET_HINTS[option.value]}`, value: option.value })),
        value: bind("/ticket"),
      },
      { id: "date", component: "DateTimeInput", label: "Event day", enableDate: true, min: today(), value: bind("/date") },
      {
        id: "dietary",
        component: "ChoicePicker",
        label: "Dietary needs, optional",
        variant: "multipleSelection",
        displayStyle: "chips",
        options: DIETARY.map((option) => ({ label: option.label, value: option.value })),
        value: bind("/dietary"),
      },
      { id: "newsletter", component: "CheckBox", label: "Send me event updates", value: bind("/newsletter") },
      ...errorText(error),
      ...actions([button("back", "Back", "back", 2), button("next", "Next", "next", 2, true)]),
    ]);
  }

  const dietary = form.dietary.map((value) => optionLabel(DIETARY, value)).join(", ") || "None";
  const rows: Array<[string, string]> = [
    ["Name", form.name.trim()],
    ["Email", form.email],
    ["Location", locationLabel(form.location)],
    ["Ticket", optionLabel(TICKETS, form.ticket[0] ?? "")],
    ["Event day", form.date],
    ["Dietary needs", dietary],
    ["Event updates", form.newsletter ? "Yes" : "No"],
  ];
  return body([
    ...stepHeader(3, "Review", "Check the details, then confirm."),
    ...rows.map(([name, value], index) => text(`review_${index}`, `**${name}:** ${value}`)),
    { id: "confirmed", component: "CheckBox", label: "These details are correct", value: bind("/confirmed") },
    ...errorText(error),
    ...actions([button("back", "Back", "back", 3), button("submit", "Submit", "submit", undefined, true)]),
  ]);
}

function dataModel(form: FormValues): Record<string, unknown> {
  return {
    name: form.name,
    email: form.email,
    location: form.location ? [form.location] : [],
    locationText: form.location ? `Location: ${locationLabel(form.location)}` : "No location selected",
    locationQuery: "",
    ticket: form.ticket,
    date: form.date,
    dietary: form.dietary,
    newsletter: form.newsletter,
    confirmed: form.confirmed,
  };
}

// A new surface per result: each tool result renders as its own card in the conversation.
export function a2uiStep(
  step: Step | "done",
  form: FormValues,
  extras: { error?: string; reference?: string } = {},
): Message[] {
  const surfaceId = `registration-${randomUUID().slice(0, 8)}`;
  return [
    { version: A2UI_VERSION, createSurface: { surfaceId, catalogId: CATALOG_ID } },
    { version: A2UI_VERSION, updateComponents: { surfaceId, components: stepComponents(step, form, extras) } },
    { version: A2UI_VERSION, updateDataModel: { surfaceId, path: "/", value: dataModel(form) } },
  ];
}

// Matches for a location search, one button each. Choosing one is handled by the view.
export function locationResults(query: string): Message[] {
  const surfaceId = `locations-${randomUUID().slice(0, 8)}`;
  const matches = searchLocations(query);
  const caption =
    matches.length === 0
      ? `No locations match "${query.trim()}".`
      : `${matches.length} location${matches.length === 1 ? "" : "s"}.`;
  const rows = matches.flatMap((item) => {
    const id = `loc_${item.code}`;
    return [
      {
        id,
        component: "Button",
        child: `${id}_label`,
        action: { event: { name: "choose_location", context: { code: item.code, label: locationLabel(item.code) } } },
      },
      text(`${id}_label`, locationLabel(item.code)),
    ] as Component[];
  });
  const buttonIds = matches.map((item) => `loc_${item.code}`);
  const components: Component[] = [
    { id: "root", component: "Card", child: "list" },
    column("list", ["caption", ...buttonIds]),
    text("caption", caption, "caption"),
    ...rows,
  ];
  return [
    { version: A2UI_VERSION, createSurface: { surfaceId, catalogId: CATALOG_ID } },
    { version: A2UI_VERSION, updateComponents: { surfaceId, components } },
    { version: A2UI_VERSION, updateDataModel: { surfaceId, path: "/", value: {} } },
  ];
}

const today = () => new Date().toISOString().slice(0, 10);

function optionLabel(options: readonly { label: string; value: string }[], value: string): string {
  return options.find((option) => option.value === value)?.label ?? value;
}
