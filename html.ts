// HTML fragments for the registration form. The MCP App inserts these as-is.
import { locationLabel, searchLocations } from "./locations.js";

export const HTML_MIME_TYPE = "text/html";
export type Step = 1 | 2 | 3;

export const TICKETS = [
  { label: "Standard", value: "standard" },
  { label: "VIP", value: "vip" },
  { label: "Student", value: "student" },
] as const;

export const DIETARY = [
  { label: "Vegetarian", value: "vegetarian" },
  { label: "Vegan", value: "vegan" },
  { label: "Gluten free", value: "gluten_free" },
] as const;

export interface FormValues {
  name: string;
  email: string;
  location: string;
  ticket: string[];
  date: string;
  dietary: string[];
  newsletter: boolean;
  confirmed: boolean;
}

export const emptyForm = (): FormValues => ({
  name: "",
  email: "",
  location: "",
  ticket: ["standard"],
  date: "",
  dietary: [],
  newsletter: false,
  confirmed: false,
});

const esc = (value: string) =>
  value.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!);

const hidden = (name: string, value: string) => `<input type="hidden" name="${name}" value="${esc(value)}">`;

const TOOL_NAME = "open_registration_form";
const button = (label: string, action: string, step?: Step, primary = false) =>
  `<button type="button" class="${primary ? "primary" : "ghost"}" data-tool="${TOOL_NAME}" data-action="${action}"${step ? ` data-step="${step}"` : ""}>${label}</button>`;

function hiddenRest(form: FormValues, shown: Array<keyof FormValues>): string {
  const fields: string[] = [];
  if (!shown.includes("name")) fields.push(hidden("name", form.name));
  if (!shown.includes("email")) fields.push(hidden("email", form.email));
  if (!shown.includes("location")) fields.push(hidden("location", form.location));
  if (!shown.includes("ticket")) fields.push(hidden("ticket", form.ticket[0] ?? ""));
  if (!shown.includes("date")) fields.push(hidden("date", form.date));
  if (!shown.includes("dietary")) for (const value of form.dietary) fields.push(hidden("dietary", value));
  if (!shown.includes("newsletter")) fields.push(hidden("newsletter", String(form.newsletter)));
  if (!shown.includes("confirmed")) fields.push(hidden("confirmed", String(form.confirmed)));
  return fields.join("");
}

// Suggestion buttons only. The app inserts this into #location-results.
export function locationListHtml(query = ""): string {
  const matches = searchLocations(query);
  if (matches.length === 0) return `<p class="empty">No locations</p>`;
  return matches
    .map((item) => `<button type="button" role="option" data-location="${esc(item.code)}">${esc(locationLabel(item.code))}</button>`)
    .join("");
}

function errorLine(error?: string): string {
  return `<p class="error" role="${error ? "alert" : "status"}">${esc(error ?? "")}</p>`;
}

const STEPS = ["About you", "Your ticket", "Review"] as const;

function progress(current: Step): string {
  const marks = STEPS.map((name, index) => {
    const number = index + 1;
    const state = number < current ? "done" : number === current ? "current" : "";
    return `<li class="${state}"><span>${number}</span>${name}</li>`;
  }).join("");
  return `<ol class="progress" aria-label="Step ${current} of 3">${marks}</ol>`;
}

function card(inner: string): string {
  return `<section class="card">${inner}</section>`;
}

export function stepHtml(step: Step | "done", form: FormValues, extras: { error?: string; reference?: string } = {}): string {
  const { error, reference } = extras;
  if (step === "done") {
    return card(`
      <p class="eyebrow">Registration complete</p>
      <h2>You're registered</h2>
      <p class="reference">${esc(reference ?? "")}</p>
      <p class="lede">${esc(form.name)} · ${esc(form.email)}</p>
      <p class="lede">${esc(locationLabel(form.location))} · ${esc(label(TICKETS, form.ticket[0] ?? ""))} · ${esc(form.date)}</p>
      <p class="actions">${button("Register someone else", "restart", undefined, true)}</p>`);
  }

  if (step === 1) {
    return card(`<form>
      ${progress(1)}
      <h2>About you</h2>
      <p class="lede">We'll use this to send the confirmation.</p>
      ${hiddenRest(form, ["name", "email", "location"])}
      <label class="field"><span>Full name</span><input name="name" value="${esc(form.name)}" autocomplete="name" placeholder="Ada Lovelace"></label>
      <label class="field"><span>Email</span><input name="email" type="email" value="${esc(form.email)}" autocomplete="email" placeholder="ada@example.com"></label>
      <div class="location">
        <label class="field" for="location-query"><span>Location</span>
          <input id="location-query" role="combobox" aria-autocomplete="list" aria-expanded="true" aria-controls="location-results" value="${esc(locationLabel(form.location))}" placeholder="Type a city" autocomplete="off">
        </label>
        ${hidden("location", form.location)}
        <div id="location-results" class="results" role="listbox">${locationListHtml("")}</div>
      </div>
      ${errorLine(error)}
      <p class="actions">${button("Next", "next", 1, true)}</p>
    </form>`);
  }

  if (step === 2) {
    const today = new Date().toISOString().slice(0, 10);
    const hints: Record<string, string> = { standard: "General admission", vip: "Reserved seating", student: "Valid student ID" };
    const tickets = TICKETS.map(
      (option) => `<label class="choice">
        <input type="radio" name="ticket" value="${option.value}"${form.ticket[0] === option.value ? " checked" : ""}>
        <span><strong>${option.label}</strong><small>${hints[option.value]}</small></span>
      </label>`,
    ).join("");
    const dietary = DIETARY.map(
      (option) => `<label class="pill">
        <input type="checkbox" name="dietary" value="${option.value}"${form.dietary.includes(option.value) ? " checked" : ""}>
        <span>${option.label}</span>
      </label>`,
    ).join("");
    return card(`<form>
      ${progress(2)}
      <h2>Your ticket</h2>
      ${hiddenRest(form, ["ticket", "date", "dietary", "newsletter"])}
      <fieldset class="choices"><legend>Ticket type</legend>${tickets}</fieldset>
      <label class="field"><span>Event day</span><input name="date" type="date" min="${today}" value="${esc(form.date)}"></label>
      <fieldset class="pills"><legend>Dietary needs, optional</legend>${dietary}</fieldset>
      <label class="check"><input type="checkbox" name="newsletter" value="true"${form.newsletter ? " checked" : ""}><span>Send me event updates</span></label>
      ${errorLine(error)}
      <p class="actions">${button("Back", "back", 2)}${button("Next", "next", 2, true)}</p>
    </form>`);
  }

  const dietary = form.dietary.map((value) => label(DIETARY, value)).join(", ") || "None";
  const row = (name: string, value: string) => `<div><dt>${name}</dt><dd>${esc(value)}</dd></div>`;
  return card(`<form>
    ${progress(3)}
    <h2>Review</h2>
    <p class="lede">Check the details, then confirm.</p>
    ${hiddenRest(form, ["confirmed"])}
    <dl class="review">
      ${row("Name", form.name.trim())}
      ${row("Email", form.email)}
      ${row("Location", locationLabel(form.location))}
      ${row("Ticket", label(TICKETS, form.ticket[0] ?? ""))}
      ${row("Event day", form.date)}
      ${row("Dietary needs", dietary)}
      ${row("Event updates", form.newsletter ? "Yes" : "No")}
    </dl>
    <label class="check"><input type="checkbox" name="confirmed" value="true"${form.confirmed ? " checked" : ""}><span>These details are correct</span></label>
    ${errorLine(error)}
    <p class="actions">${button("Back", "back", 3)}${button("Submit", "submit", undefined, true)}</p>
  </form>`);
}

function label(options: readonly { label: string; value: string }[], value: string): string {
  return options.find((option) => option.value === value)?.label ?? value;
}
