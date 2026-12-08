// End-to-end test over HTTP. The test acts as an A2UI host: it reads each A2UI surface, edits the
// data model the way a user would, and forwards button actions the way a renderer does.
import assert from "node:assert/strict";
import nodeHttp from "node:http";
import type { AddressInfo } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { EXTENSION_ID, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import {
  A2UI_ACTIONS,
  A2UI_EXTENSION_ID,
  A2UI_LOCATIONS_URI,
  A2UI_MIME_TYPE,
  A2UI_URI,
  A2UI_VERSION,
  A2UI_VIEW_ACTIONS,
  CATALOG_ID,
} from "./a2ui.js";
import { APP_URI, createHttpApp, registrations } from "./server.js";

const http = createHttpApp().listen(0);
await new Promise((resolve) => http.once("listening", resolve));
const url = new URL(`http://127.0.0.1:${(http.address() as AddressInfo).port}/mcp`);

const client = new Client({ name: "validate", version: "1.0.0" });
await client.connect(new StreamableHTTPClientTransport(url));

let passed = 0;
async function test(name: string, fn: () => Promise<void>) {
  await fn();
  passed++;
  console.log(`ok - ${name}`);
}

type A2uiComponent = { id: string; component: string } & Record<string, unknown>;
type A2uiMessage = Record<string, unknown> & { version: string };
interface A2uiSurface {
  surfaceId: string;
  components: Map<string, A2uiComponent>;
  data: Record<string, unknown>;
}

// Required properties per component, from the v1.0 Basic Catalog.
const BASIC_CATALOG: Record<string, string[]> = {
  Text: ["text"],
  Button: ["child", "action"],
  TextField: ["label", "value"],
  ChoicePicker: ["options", "value"],
  CheckBox: ["label", "value"],
  DateTimeInput: ["value"],
  Column: ["children"],
  Row: ["children"],
  Card: ["child"],
};

// v1.0 bindings are {"@path": "/x"}. A v0.9-style {"path": "/x"} binding would render as a literal object.
function noV09Bindings(value: unknown, where: string): void {
  if (Array.isArray(value)) {
    for (const item of value) noV09Bindings(item, where);
    return;
  }
  if (value && typeof value === "object") {
    const keys = Object.keys(value);
    assert.ok(!(keys.length === 1 && keys[0] === "path"), `${where} uses {"@path"}, not {"path"}`);
    for (const item of Object.values(value)) noV09Bindings(item, where);
  }
}

// Same structural checks a renderer applies: one surface, a root, resolvable and reachable children.
function checkSurface(messages: A2uiMessage[]): A2uiSurface {
  assert.ok(Array.isArray(messages) && messages.length === 3, "createSurface, updateComponents, updateDataModel");
  for (const message of messages) assert.equal(message.version, A2UI_VERSION);
  const create = messages[0].createSurface as { surfaceId: string; catalogId: string };
  const update = messages[1].updateComponents as { surfaceId: string; components: A2uiComponent[] };
  const model = messages[2].updateDataModel as { surfaceId: string; path: string; value: Record<string, unknown> };
  assert.ok(create && update && model, "message order");
  assert.equal(create.catalogId, CATALOG_ID);
  assert.equal(update.surfaceId, create.surfaceId);
  assert.equal(model.surfaceId, create.surfaceId);
  assert.equal(model.path, "/");

  const components = new Map<string, A2uiComponent>();
  for (const component of update.components) {
    assert.ok(!components.has(component.id), `unique id ${component.id}`);
    components.set(component.id, component);
    const required = BASIC_CATALOG[component.component];
    assert.ok(required, `${component.component} is in the Basic Catalog`);
    for (const property of required) assert.ok(property in component, `${component.id} has ${property}`);
    if (component.component === "Text" && "variant" in component) {
      assert.ok(["caption", "body"].includes(component.variant as string), `${component.id} uses a v1.0 Text variant`);
    }
    noV09Bindings(component, component.id);
    if (component.component === "Button") {
      const event = (component.action as { event?: { name?: string } }).event;
      const known = [...A2UI_ACTIONS, ...A2UI_VIEW_ACTIONS] as string[];
      assert.ok(event && known.includes(event.name ?? ""), `${component.id} sends a known action`);
    }
  }
  assert.ok(components.has("root"), "root component");

  const reached = new Set<string>();
  const visit = (id: string) => {
    const component = components.get(id);
    assert.ok(component, `child ${id} exists`);
    if (reached.has(id)) return;
    reached.add(id);
    if (typeof component.child === "string") visit(component.child);
    if (Array.isArray(component.children)) for (const child of component.children) visit(child as string);
  };
  visit("root");
  assert.equal(reached.size, components.size, "every component is reachable from root");
  return { surfaceId: create.surfaceId, components, data: model.value };
}

// A tool result carries a text summary and one A2UI resource. It has no HTML and no structuredContent.
function surfaceOf(result: CallToolResult, uri = A2UI_URI): A2uiSurface {
  assert.notEqual(result.isError, true, "tool result is not an error");
  assert.deepEqual(result.content.map((item) => item.type), ["text", "resource"], "a text summary, then the A2UI surface");
  assert.equal(result.structuredContent, undefined, "A2UI only: no structuredContent");
  assert.deepEqual(result._meta, { [A2UI_EXTENSION_ID]: { resourceUri: [] } }, "the result is self-contained");
  const block = result.content[1];
  assert.ok(block.type === "resource", "A2UI resource");
  assert.equal(block.resource.uri, uri);
  assert.equal(block.resource.mimeType, A2UI_MIME_TYPE);
  assert.deepEqual(block.annotations?.audience, ["user"], "A2UI JSON stays out of the model context");
  assert.ok("text" in block.resource);
  const surface = checkSurface(JSON.parse(block.resource.text) as A2uiMessage[]);
  if (uri === A2UI_LOCATIONS_URI) assert.match(surface.surfaceId, /^locations-/);
  else assert.match(surface.surfaceId, /^registration-/);
  return surface;
}

// Titles are Markdown headings in v1.0, so the marker is dropped before comparing.
const titleOf = (current: A2uiSurface) => String(current.components.get("title")?.text).replace(/^#+\s*/, "");
const errorOf = (current: A2uiSurface) => current.components.get("error")?.text;
const textOf = (current: A2uiSurface) =>
  [...current.components.values()]
    .filter((component) => component.component === "Text")
    .map((component) => String(component.text))
    .join("\n");
const listedCodes = (current: A2uiSurface) =>
  [...current.components.values()]
    .filter((component) => component.component === "Button")
    .map((component) => (component.action as { event: { context: { code: string } } }).event.context.code);

const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);

// The form surface and the open location list, as the view holds them.
let surface: A2uiSurface;
let locationList: A2uiSurface | undefined;

// The view's data-model binding: a path in the action context reads the current value.
function resolve(current: A2uiSurface, context: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(context).map(([key, value]) => {
      const path = (value as { "@path"?: string })?.["@path"];
      return [key, path ? current.data[path.slice(1)] : value];
    }),
  );
}

function buttonNamed(current: A2uiSurface, label: string) {
  const found = [...current.components.values()].find(
    (component) => component.component === "Button" && current.components.get(component.child as string)?.text === label,
  );
  assert.ok(found, `no ${label} button on the A2UI surface`);
  return found;
}

async function open(args: Record<string, unknown> = {}): Promise<CallToolResult> {
  const result = (await client.callTool({ name: "open_registration_form", arguments: args })) as CallToolResult;
  surface = surfaceOf(result);
  locationList = undefined;
  return result;
}

// Acts as the view. Edits the data model, then forwards the button's action event.
async function press(label: string, edits: Record<string, unknown> = {}): Promise<CallToolResult> {
  Object.assign(surface.data, edits);
  const pressed = buttonNamed(surface, label);
  const event = (pressed.action as { event: { name: string; context: Record<string, unknown> } }).event;
  const context = resolve(surface, event.context);
  if (event.name === "search_locations") {
    const result = (await client.callTool({
      name: "search_locations",
      arguments: { query: String(context.query ?? "") },
    })) as CallToolResult;
    locationList = surfaceOf(result, A2UI_LOCATIONS_URI);
    return result;
  }
  const result = (await client.callTool({
    name: "a2ui_action",
    arguments: {
      name: event.name,
      surfaceId: surface.surfaceId,
      sourceComponentId: pressed.id,
      timestamp: new Date().toISOString(),
      context,
    },
  })) as CallToolResult;
  surface = surfaceOf(result);
  locationList = undefined;
  return result;
}

// Acts as the view for a click on a search result: sets the form's location, then closes the list.
function choose(code: string): void {
  assert.ok(locationList, "a location search is open");
  const option = [...locationList.components.values()].find(
    (component) =>
      component.component === "Button" && (component.action as { event: { context: { code: string } } }).event.context.code === code,
  );
  assert.ok(option, `${code} is in the results`);
  const { label } = (option.action as { event: { context: { label: string } } }).event.context;
  surface.data.location = [code];
  surface.data.locationText = `Location: ${label}`;
  locationList = undefined;
}

const requestHealth = (port: number, hostHeader: string): Promise<{ status: number; body: string }> =>
  new Promise((resolve, reject) => {
    const req = nodeHttp.request(
      { hostname: "127.0.0.1", port, path: "/health", method: "GET", headers: { host: hostHeader } },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString() }));
      },
    );
    req.on("error", reject);
    req.end();
  });

await test("health check", async () => {
  const response = await fetch(new URL("/health", url));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type")?.split(";")[0], "application/json");
  assert.deepEqual(await response.json(), { status: "ok" });
});

await test("health check rejects a foreign host locally", async () => {
  const { status, body } = await requestHealth((http.address() as AddressInfo).port, "sp-connector.vercel.app");
  assert.equal(status, 403);
  assert.match(body, /Invalid Host: sp-connector\.vercel\.app/);
});

await test("health check allows the public host on Vercel", async () => {
  const previous = process.env.VERCEL;
  process.env.VERCEL = "1";
  const deployed = createHttpApp().listen(0);
  try {
    await new Promise((resolve) => deployed.once("listening", resolve));
    const { status, body } = await requestHealth((deployed.address() as AddressInfo).port, "sp-connector.vercel.app");
    assert.equal(status, 200);
    assert.deepEqual(JSON.parse(body), { status: "ok" });
  } finally {
    if (previous === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = previous;
    deployed.close();
  }
});

await test("server declares the A2UI and MCP Apps extensions", async () => {
  const extensions = (client.getServerCapabilities() as { extensions?: Record<string, unknown> })?.extensions;
  assert.deepEqual(extensions, {
    [A2UI_EXTENSION_ID]: {},
    [EXTENSION_ID]: { mimeTypes: [RESOURCE_MIME_TYPE] },
  });
  assert.ok((client.getServerCapabilities() as { resources?: unknown }).resources, "resources capability declared");
});

await test("every resource is registered and resolves", async () => {
  const { resources } = await client.listResources();
  assert.deepEqual(resources.map((resource) => resource.uri).sort(), [APP_URI, A2UI_LOCATIONS_URI, A2UI_URI].sort());
  const byUri = Object.fromEntries(resources.map((resource) => [resource.uri, resource.mimeType]));
  assert.equal(byUri[APP_URI], RESOURCE_MIME_TYPE, "the app shell is an MCP App");
  assert.equal(byUri[A2UI_URI], A2UI_MIME_TYPE);
  assert.equal(byUri[A2UI_LOCATIONS_URI], A2UI_MIME_TYPE);
  const { contents } = await client.readResource({ uri: A2UI_URI });
  assert.equal(contents[0].mimeType, A2UI_MIME_TYPE);
  const form = checkSurface(JSON.parse("text" in contents[0] ? contents[0].text : "[]") as A2uiMessage[]);
  assert.ok(form.components.has("next"), "the resource is step 1");
  const list = await client.readResource({ uri: A2UI_LOCATIONS_URI });
  assert.equal(list.contents[0].mimeType, A2UI_MIME_TYPE);
  checkSurface(JSON.parse("text" in list.contents[0] ? list.contents[0].text : "[]") as A2uiMessage[]);
});

await test("tools and visibility", async () => {
  const { tools } = await client.listTools();
  const byName = Object.fromEntries(tools.map((tool) => [tool.name, tool]));
  assert.deepEqual(Object.keys(byName).sort(), ["a2ui_action", "open_registration_form", "search_locations"]);
  type Link = { resourceUri?: string; mimeType?: string; visibility: string[] };
  const metaOf = (name: string) => byName[name]._meta as Record<string, Link>;

  // Each form tool points A2UI hosts at its a2ui:// layout and MCP Apps hosts at the ui:// app.
  for (const [name, uri, visibility] of [
    ["open_registration_form", A2UI_URI, ["model", "app"]],
    ["search_locations", A2UI_LOCATIONS_URI, ["model", "app"]],
  ] as const) {
    const meta = metaOf(name);
    assert.equal(meta[A2UI_EXTENSION_ID].resourceUri, uri, `${name} links its a2ui:// layout`);
    assert.equal(meta[A2UI_EXTENSION_ID].mimeType, A2UI_MIME_TYPE);
    assert.deepEqual(meta[A2UI_EXTENSION_ID].visibility, visibility);
    assert.equal(meta.ui.resourceUri, APP_URI, `${name} has _meta.ui.resourceUri pointing at ui://`);
    assert.deepEqual(meta.ui.visibility, visibility);
  }

  // The reserved transport tool is app-only and has no layout of its own.
  const action = metaOf("a2ui_action");
  assert.deepEqual(action[A2UI_EXTENSION_ID], { visibility: ["app"] });
  assert.deepEqual(action.ui, { visibility: ["app"] });

  // The MCP Apps pointer is always ui://, and the A2UI pointer is always a2ui://. Neither is mixed up.
  for (const tool of tools) {
    const meta = tool._meta as Record<string, Link>;
    if (meta.ui.resourceUri !== undefined) assert.match(meta.ui.resourceUri, /^ui:\/\//, tool.name);
    if (meta[A2UI_EXTENSION_ID].resourceUri !== undefined) assert.match(meta[A2UI_EXTENSION_ID].resourceUri, /^a2ui:\/\//, tool.name);
  }
});

await test("ui:// resource is a single-file MCP App with an A2UI view", async () => {
  const { contents } = await client.readResource({ uri: APP_URI });
  assert.equal(contents.length, 1);
  assert.equal(contents[0].mimeType, RESOURCE_MIME_TYPE);
  const htmlText = "text" in contents[0] ? contents[0].text : "";
  assert.match(htmlText, /<main id="view"><\/main>/);
  assert.match(htmlText, /<section id="locations"/);
  assert.doesNotMatch(htmlText, /<script[^>]+src=/, "no external scripts");
  assert.doesNotMatch(htmlText, /<link[^>]+rel="stylesheet"/, "no external stylesheets");
});

await test("blank search lists the first locations as A2UI", async () => {
  const result = (await client.callTool({ name: "search_locations", arguments: {} })) as CallToolResult;
  const list = surfaceOf(result, A2UI_LOCATIONS_URI);
  assert.deepEqual(listedCodes(list), ["LIS", "NYC", "LON", "PAR", "TYO", "SYD", "BER", "DXB"]);
  assert.match(textOf(list), /8 locations/);
  assert.match(textOf(list), /Lisbon, Portugal \(LIS\)/);
});

await test("typed search filters the list", async () => {
  const result = (await client.callTool({ name: "search_locations", arguments: { query: "lis" } })) as CallToolResult;
  const list = surfaceOf(result, A2UI_LOCATIONS_URI);
  assert.deepEqual(listedCodes(list), ["LIS"]);
  assert.match(textOf(list), /1 location\./);
});

await test("unknown search is empty", async () => {
  const result = (await client.callTool({ name: "search_locations", arguments: { query: "zzzz" } })) as CallToolResult;
  const list = surfaceOf(result, A2UI_LOCATIONS_URI);
  assert.deepEqual(listedCodes(list), []);
  assert.match(textOf(list), /No locations match "zzzz"\./);
});

await test("no tool result carries HTML", async () => {
  const opened = (await client.callTool({ name: "open_registration_form", arguments: {} })) as CallToolResult;
  const searched = (await client.callTool({ name: "search_locations", arguments: { query: "" } })) as CallToolResult;
  const acted = (await client.callTool({
    name: "a2ui_action",
    arguments: { name: "next", context: { name: "Ada", email: "ada@example.com" } },
  })) as CallToolResult;
  for (const result of [opened, searched, acted]) {
    assert.doesNotMatch(JSON.stringify(result), /text\/html|<\w+[^>]*>/);
    assert.equal(result.structuredContent, undefined);
  }
});

await test("open shows step 1", async () => {
  await open();
  assert.equal(titleOf(surface), "About you");
  assert.equal(buttonNamed(surface, "Search locations").id, "location_search");
  assert.ok(surface.components.has("location_query"), "location search field");
  assert.equal(surface.data.name, "");
  assert.deepEqual(surface.data.location, []);
  assert.equal(surface.data.locationText, "No location selected");
});

await test("step 1 rejects a bad email on the server", async () => {
  await press("Next", { name: "Ada Lovelace", email: "not-an-email" });
  assert.equal(titleOf(surface), "About you");
  assert.match(String(errorOf(surface)), /Enter a valid email/);
  assert.equal(surface.data.name, "Ada Lovelace");
});

await test("step 1 requires a known location", async () => {
  await press("Next", { email: "ada@example.com" });
  assert.equal(titleOf(surface), "About you");
  assert.match(String(errorOf(surface)), /Pick a location/);
  const rejected = (await client.callTool({
    name: "open_registration_form",
    arguments: { action: "next", step: 1, name: "Ada Lovelace", email: "ada@example.com", location: "NOPE" },
  })) as CallToolResult;
  assert.match(String(errorOf(surfaceOf(rejected))), /Pick a location/);
});

await test("searching then choosing a result sets the location", async () => {
  await press("Search locations", { locationQuery: "lis" });
  assert.ok(locationList, "results are open");
  assert.deepEqual(listedCodes(locationList), ["LIS"]);
  choose("LIS");
  assert.deepEqual(surface.data.location, ["LIS"]);
  assert.equal(surface.data.locationText, "Location: Lisbon, Portugal (LIS)");
  assert.equal(locationList, undefined, "the list closes after a choice");
});

await test("step 1 to step 2", async () => {
  await press("Next", { name: "Ada Lovelace", email: "ada@example.com" });
  assert.equal(titleOf(surface), "Your ticket");
  assert.equal(surface.data.name, "Ada Lovelace", "name carried in the data model");
  assert.deepEqual(surface.data.location, ["LIS"]);
  assert.equal(errorOf(surface), undefined, "no error on the new step");
});

await test("step 2 rejects a past date", async () => {
  await press("Next", { date: "2000-01-01" });
  assert.equal(titleOf(surface), "Your ticket");
  assert.match(String(errorOf(surface)), /Pick today or a later day/);
});

await test("back keeps values", async () => {
  await press("Back", { ticket: ["vip"], date: tomorrow });
  assert.equal(titleOf(surface), "About you");
  assert.equal(surface.data.email, "ada@example.com");
  assert.deepEqual(surface.data.location, ["LIS"]);
  assert.match(String(surface.data.locationText), /Lisbon, Portugal \(LIS\)/);
  await press("Next");
  assert.equal(titleOf(surface), "Your ticket");
  assert.deepEqual(surface.data.ticket, ["vip"]);
  assert.equal(surface.data.date, tomorrow);
});

await test("step 2 to review", async () => {
  await press("Next", { dietary: ["vegan"], newsletter: true });
  assert.equal(titleOf(surface), "Review");
  assert.match(textOf(surface), /Lisbon, Portugal \(LIS\)/);
  assert.match(textOf(surface), /VIP/);
  assert.match(textOf(surface), /Vegan/);
  assert.match(textOf(surface), /Event updates:\*\* Yes/);
  assert.equal(surface.data.confirmed, false);
});

await test("submit needs confirmation", async () => {
  await press("Submit");
  assert.equal(titleOf(surface), "Review");
  assert.match(String(errorOf(surface)), /Confirm the details first/);
  assert.equal(registrations.size, 0);
});

await test("submit stores the registration", async () => {
  const result = await press("Submit", { confirmed: true });
  assert.equal(titleOf(surface), "You're registered");
  assert.equal(registrations.size, 1);
  const [saved] = registrations.values();
  assert.equal(saved.email, "ada@example.com");
  assert.equal(saved.location, "LIS");
  assert.deepEqual(saved.ticket, ["vip"]);
  assert.match(String(surface.components.get("reference")?.text), new RegExp(saved.reference));
  assert.match(JSON.stringify(result.content[0]), new RegExp(saved.reference));
});

await test("submit re-validates every step", async () => {
  const result = (await client.callTool({
    name: "open_registration_form",
    arguments: { action: "submit", name: "", email: "x@example.com", ticket: "vip", date: tomorrow, newsletter: false, confirmed: true },
  })) as CallToolResult;
  assert.match(String(errorOf(surfaceOf(result))), /Name is required/);
  assert.equal(registrations.size, 1);
});

await test("restart clears the form", async () => {
  await press("Register someone else");
  assert.equal(titleOf(surface), "About you");
  assert.equal(surface.data.name, "");
  assert.deepEqual(surface.data.location, []);
});

await test("a2ui_action rejects unknown and view-only actions", async () => {
  for (const name of ["explode", "search_locations", "choose_location"]) {
    const result = (await client.callTool({ name: "a2ui_action", arguments: { name } })) as CallToolResult;
    assert.equal(result.isError, true, name);
    assert.match(JSON.stringify(result.content), /Unknown action/);
  }
});

await client.close();
http.close();
console.log(`\n${passed} passed`);
