// MCP App view. The server sends A2UI v1.0 surfaces; this file renders them with the Basic
// Catalog and forwards button actions to the server.
import { App } from "@modelcontextprotocol/ext-apps";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { renderMarkdown } from "@a2ui/markdown-it";
import "@a2ui/lit";
import {
  basicCatalog,
  injectBasicCatalogStyles,
  MessageProcessor,
  setMarkdownRenderer,
  type ActionPayload,
  type ProcessableMessagePayload,
} from "@a2ui/web_core/v1_0";
import { html, nothing, render } from "lit";

const A2UI_MIME_TYPE = "application/a2ui+json";
// Surfaces from search_locations get this prefix (see locationResults in a2ui.ts).
const LOCATIONS_PREFIX = "locations-";

const view = document.getElementById("view")!;
const locations = document.getElementById("locations")!;

const app = new App(
  { name: "registration-a2ui-mcp-app", version: "1.0.0" },
  { availableDisplayModes: ["inline"] },
  { autoResize: true },
);

setMarkdownRenderer(renderMarkdown);
injectBasicCatalogStyles(document);

// The step currently shown. Each step is a new surface, so the old one is retired.
let formSurfaceId: string | undefined;

const processor = new MessageProcessor([basicCatalog], (action) => {
  handleAction(action).catch((error: unknown) => showStatus(`Could not reach the server: ${describe(error)}`));
});

processor.onSurfaceCreated((surface) => {
  const target = surface.id.startsWith(LOCATIONS_PREFIX) ? locations : view;
  render(html`<a2ui-surface .surface=${surface}></a2ui-surface>`, target);
});

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function showStatus(message: string): void {
  render(html`<p class="status">${message}</p>`, view);
}

function retire(surfaceId: string): void {
  processor.processMessages({ version: "1.0", deleteSurface: { surfaceId } } as ProcessableMessagePayload);
}

function clearLocations(): void {
  for (const id of [...processor.getSurfaces().keys()]) {
    if (id.startsWith(LOCATIONS_PREFIX)) retire(id);
  }
  render(nothing, locations);
}

// Applies every A2UI resource in a tool result. Text blocks are shown only when nothing renders
// (an error), so a failed step still tells the user why.
function applyToolResult(result: CallToolResult): void {
  const texts: string[] = [];
  let rendered = false;
  for (const block of result.content ?? []) {
    if (block.type === "text") {
      texts.push(block.text);
      continue;
    }
    if (block.type !== "resource" || !("text" in block.resource) || block.resource.mimeType !== A2UI_MIME_TYPE) continue;
    const messages = JSON.parse(block.resource.text) as ProcessableMessagePayload;
    const created = (messages as Array<{ createSurface?: { surfaceId: string } }>).find((item) => item.createSurface)?.createSurface;
    if (created && !created.surfaceId.startsWith(LOCATIONS_PREFIX)) {
      if (formSurfaceId && formSurfaceId !== created.surfaceId) retire(formSurfaceId);
      formSurfaceId = created.surfaceId;
    }
    processor.processMessages(messages);
    rendered = true;
  }
  if (!rendered) showStatus(texts.join(" ") || "The server sent nothing to show.");
}

function submittedSummary(result: CallToolResult): string | undefined {
  const block = result.content?.find((item) => item.type === "text");
  return block?.type === "text" && block.text.startsWith("Registration ") ? block.text : undefined;
}

// A failed submit stays on the form. Only a stored registration is given to the model.
// Context is available on the user's next message. It does not add a chat message.
async function rememberRegistration(summary: string, values: Record<string, unknown>): Promise<void> {
  try {
    await app.updateModelContext({
      content: [{ type: "text", text: `${summary}\n\n${JSON.stringify(values, null, 2)}` }],
    });
  } catch {
    // The confirmation is already on screen. A rejected update must not replace it.
  }
}

// Choosing a location sets the form's location in its data model, then closes the list.
function chooseLocation(context: Record<string, unknown>): void {
  const code = typeof context.code === "string" ? context.code : "";
  const label = typeof context.label === "string" ? context.label : code;
  const form = formSurfaceId ? processor.getSurface(formSurfaceId) : undefined;
  form?.dataModel.set("/location", code ? [code] : []);
  form?.dataModel.set("/locationText", `Location: ${label}`);
  clearLocations();
}

async function handleAction(action: ActionPayload): Promise<void> {
  if (action.name === "choose_location") {
    chooseLocation(action.context);
    return;
  }
  if (action.name === "search_locations") {
    const query = typeof action.context.query === "string" ? action.context.query : "";
    const result = await app.callServerTool({ name: "search_locations", arguments: { query } });
    clearLocations();
    applyToolResult(result);
    return;
  }
  clearLocations();
  const result = await app.callServerTool({
    name: "a2ui_action",
    arguments: { name: action.name, context: action.context },
  });
  applyToolResult(result);
  if (action.name === "submit" && !result.isError) {
    const summary = submittedSummary(result);
    if (summary) await rememberRegistration(summary, action.context);
  }
}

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
  showStatus(`Could not connect to the host: ${describe(error)}`);
}
