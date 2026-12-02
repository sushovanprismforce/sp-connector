import { App } from "@modelcontextprotocol/ext-apps";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

const HTML_MIME_TYPE = "text/html";
const view = document.getElementById("view")!;

const app = new App(
  { name: "registration-html-mcp-app", version: "1.0.0" },
  { availableDisplayModes: ["inline"] },
  { autoResize: true },
);

function showStatus(message: string): void {
  view.innerHTML = `<p class="status">${message}</p>`;
}

function htmlFrom(result: CallToolResult): string | undefined {
  for (const block of result.content ?? []) {
    if (block.type === "resource" && "text" in block.resource && block.resource.mimeType === HTML_MIME_TYPE) {
      return block.resource.text;
    }
  }
  // Hosts that flatten embedded resources still forward structuredContent to the view.
  const structured = result.structuredContent as { mimeType?: string; html?: unknown } | undefined;
  if (structured?.mimeType === HTML_MIME_TYPE && typeof structured.html === "string") return structured.html;
  return undefined;
}

let searchTimer = 0;
let searchRequest = 0;

// Location search returns a list, not a page. Drop it into the open field.
function applyLocationResults(result: CallToolResult): boolean {
  const structured = result.structuredContent as { target?: unknown; html?: unknown; query?: unknown } | undefined;
  if (structured?.target !== "locations") return false;
  const input = document.getElementById("location-query");
  const list = document.getElementById("location-results");
  if (!(input instanceof HTMLInputElement) || !list) return true;
  if (typeof structured.query === "string" && input.value !== structured.query) return true;
  if (typeof structured.html !== "string") return true;
  list.innerHTML = structured.html;
  input.setAttribute("aria-expanded", structured.html.includes("data-location=") ? "true" : "false");
  return true;
}

function applyToolResult(result: CallToolResult): void {
  if (applyLocationResults(result)) return;
  window.clearTimeout(searchTimer);
  searchRequest += 1;
  const html = htmlFrom(result);
  if (html) {
    view.innerHTML = html;
    return;
  }
  const kinds = (result.content ?? []).map((block) => (block.type === "resource" ? `resource(${block.resource.mimeType})` : block.type));
  showStatus(`No HTML in the tool result. Received: ${kinds.join(", ") || "nothing"}.`);
}

function submittedSummary(result: CallToolResult): string | undefined {
  const block = result.content?.find((item) => item.type === "text");
  return block?.type === "text" && block.text.startsWith("Registration ") ? block.text : undefined;
}

// Reads the server-rendered form the same way a submit would, including hidden fields
// that carry the values from the other steps.
function formArguments(form: HTMLFormElement, step?: string): Record<string, unknown> {
  const data = new FormData(form);
  const args: Record<string, unknown> = {};
  for (const key of new Set([...data.keys()])) {
    const values = data.getAll(key).map(String);
    args[key] = values.length > 1 ? values : values[0];
  }
  for (const box of form.querySelectorAll<HTMLInputElement>('input[type="checkbox"][name]')) {
    if (box.value !== "true") continue;
    if (!data.has(box.name)) args[box.name] = false;
    else args[box.name] = true;
  }
  if (step) args.step = Number(step);
  return args;
}

// A failed submit stays on the form. Only a stored registration is given to the model.
// Context is available on the user's next message. It does not add a chat message.
async function rememberRegistration(summary: string, args: Record<string, unknown>): Promise<void> {
  try {
    await app.updateModelContext({
      content: [{ type: "text", text: `${summary}\n\n${JSON.stringify(args, null, 2)}` }],
    });
  } catch {
    // The confirmation is already on screen. A rejected update must not replace it.
  }
}

async function callTool(name: string, args: Record<string, unknown>): Promise<void> {
  const result = await app.callServerTool({ name, arguments: args });
  applyToolResult(result);
  if (args.action === "submit" && !result.isError) {
    const summary = submittedSummary(result);
    if (summary) await rememberRegistration(summary, args);
  }
}

function chooseLocation(option: HTMLButtonElement): void {
  window.clearTimeout(searchTimer);
  searchRequest += 1;
  const form = option.closest("form");
  const hidden = form?.querySelector<HTMLInputElement>('input[name="location"]');
  const query = form?.querySelector<HTMLInputElement>("#location-query");
  if (hidden) hidden.value = option.dataset.location ?? "";
  if (query) {
    query.value = option.textContent ?? "";
    query.setAttribute("aria-expanded", "false");
  }
  const list = document.getElementById("location-results");
  if (list) list.innerHTML = "";
}

view.addEventListener("click", (event) => {
  const option = (event.target as Element).closest("button[data-location]");
  if (option instanceof HTMLButtonElement && view.contains(option)) {
    chooseLocation(option);
    return;
  }
  const button = (event.target as Element).closest("button[data-tool]");
  if (!(button instanceof HTMLButtonElement) || !view.contains(button)) return;
  const form = button.closest("form");
  const args = form instanceof HTMLFormElement ? formArguments(form, button.dataset.step) : {};
  if (button.dataset.action) args.action = button.dataset.action;
  void callTool(button.dataset.tool!, args);
});

view.addEventListener("input", (event) => {
  const input = event.target;
  if (!(input instanceof HTMLInputElement) || input.id !== "location-query") return;
  const hidden = input.form?.querySelector<HTMLInputElement>('input[name="location"]');
  if (hidden) hidden.value = "";
  const query = input.value;
  window.clearTimeout(searchTimer);
  const request = ++searchRequest;
  searchTimer = window.setTimeout(() => {
    void app
      .callServerTool({ name: "search_locations", arguments: { query } })
      .then((result) => {
        if (request !== searchRequest) return;
        applyLocationResults(result);
      });
  }, 200);
});

function applyHostTheme(theme: string | undefined): void {
  const root = document.documentElement;
  root.classList.toggle("host-dark", theme === "dark");
  root.classList.toggle("host-light", theme === "light");
}

app.ontoolresult = (params) => {
  applyToolResult(params);
};

app.onhostcontextchanged = (context) => {
  applyHostTheme(context.theme);
};

showStatus("Loading the registration form…");
try {
  await app.connect();
  applyHostTheme(app.getHostContext()?.theme);
} catch (error) {
  showStatus(`Could not connect to the host: ${error instanceof Error ? error.message : String(error)}`);
}
