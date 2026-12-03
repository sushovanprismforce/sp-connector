// End-to-end test over HTTP. Button clicks are read from the returned HTML the way src/main.ts reads the form.
import assert from "node:assert/strict";
import nodeHttp from "node:http";
import type { AddressInfo } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { EXTENSION_ID, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { A2UI_ACTIONS, A2UI_MIME_TYPE, A2UI_URI, A2UI_VERSION, CATALOG_ID } from "./a2ui.js";
import { HTML_MIME_TYPE } from "./html.js";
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

const decode = (value: string) =>
  value.replace(/&amp;|&lt;|&gt;|&quot;|&#39;/g, (entity) => ({ "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'" })[entity]!);

function attrs(source: string): Record<string, string | true> {
  const out: Record<string, string | true> = {};
  for (const match of source.matchAll(/([A-Za-z_:][\w:.-]*)(?:\s*=\s*"([^"]*)")?/g)) out[match[1]] = match[2] ?? true;
  return out;
}

type A2uiComponent = { id: string; component: string } & Record<string, unknown>;
type A2uiMessage = Record<string, unknown> & { version: string };
interface A2uiSurface {
  surfaceId: string;
  components: Map<string, A2uiComponent>;
  data: Record<string, unknown>;
}

// Required properties per component, from the v0.9 Basic Catalog.
const BASIC_CATALOG: Record<string, string[]> = {
  Text: ["text"],
  Button: ["child", "action"],
  TextField: ["label"],
  ChoicePicker: ["options", "value"],
  CheckBox: ["label", "value"],
  DateTimeInput: ["value"],
  Column: ["children"],
  Row: ["children"],
  Card: ["child"],
};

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
    if (component.component === "Button") {
      const event = (component.action as { event?: { name?: string } }).event;
      assert.ok(event && (A2UI_ACTIONS as readonly string[]).includes(event.name ?? ""), `${component.id} sends a known action`);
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

function a2uiOf(result: CallToolResult): A2uiSurface {
  const block = result.content.find((item) => item.type === "resource");
  assert.ok(block && block.type === "resource", "one A2UI resource");
  assert.equal(block.resource.uri, A2UI_URI);
  assert.equal(block.resource.mimeType, A2UI_MIME_TYPE);
  assert.deepEqual(block.annotations?.audience, ["user"], "A2UI JSON stays out of the model context");
  assert.ok("text" in block.resource);
  return checkSurface(JSON.parse(block.resource.text) as A2uiMessage[]);
}

function htmlOf(result: CallToolResult): string {
  assert.notEqual(result.isError, true, "tool result is not an error");
  const structured = result.structuredContent as { mimeType?: string; html?: string; target?: string; query?: string };
  const expected = structured?.target === "locations" ? ["text"] : ["text", "resource"];
  assert.deepEqual(
    result.content.map((item) => item.type),
    expected,
    "a text summary, plus the A2UI surface for form steps",
  );
  if (expected.length === 2) a2uiOf(result);
  assert.equal(structured?.mimeType, HTML_MIME_TYPE);
  assert.equal(typeof structured.html, "string");
  const html = structured.html!;
  if (structured.target === undefined) {
    assert.deepEqual(result.structuredContent, { mimeType: HTML_MIME_TYPE, html });
  } else {
    assert.equal(structured.target, "locations");
    assert.equal(typeof structured.query, "string");
    assert.deepEqual(result.structuredContent, {
      mimeType: HTML_MIME_TYPE,
      html,
      target: "locations",
      query: structured.query,
    });
  }
  return html;
}

// Same rules as formArguments in src/main.ts.
function formArguments(html: string): Record<string, unknown> {
  const data = new Map<string, string[]>();
  for (const match of html.matchAll(/<input\b([^>]*)>/g)) {
    const input = attrs(match[1]);
    if (typeof input.name !== "string") continue;
    const type = typeof input.type === "string" ? input.type : "text";
    if ((type === "checkbox" || type === "radio") && !("checked" in input)) continue;
    const values = data.get(input.name) ?? [];
    values.push(typeof input.value === "string" ? decode(input.value) : "");
    data.set(input.name, values);
  }
  const args: Record<string, unknown> = {};
  for (const [name, values] of data) args[name] = values.length > 1 ? values : values[0];
  for (const match of html.matchAll(/<input\b([^>]*)>/g)) {
    const input = attrs(match[1]);
    if (input.type !== "checkbox" || input.value !== "true" || typeof input.name !== "string") continue;
    if (!data.has(input.name)) args[input.name] = false;
    else args[input.name] = true;
  }
  return args;
}

function button(html: string, label: string): { tool: string; action?: string; step?: string } {
  for (const match of html.matchAll(/<button\b([^>]*)>([^<]*)<\/button>/g)) {
    if (match[2] !== label) continue;
    const attributes = attrs(match[1]);
    assert.equal(attributes["data-tool"], "open_registration_form");
    return {
      tool: attributes["data-tool"],
      action: typeof attributes["data-action"] === "string" ? attributes["data-action"] : undefined,
      step: typeof attributes["data-step"] === "string" ? attributes["data-step"] : undefined,
    };
  }
  assert.fail(`no ${label} button`);
}

let html = "";
async function call(name: string, args: Record<string, unknown>) {
  const result = (await client.callTool({ name, arguments: args })) as CallToolResult;
  html = htmlOf(result);
  return result;
}

async function click(label: string, edits: Record<string, unknown> = {}) {
  const pressed = button(html, label);
  const args = { ...formArguments(html), ...edits };
  if (pressed.action) args.action = pressed.action;
  if (pressed.step) args.step = Number(pressed.step);
  return call(pressed.tool, args);
}

const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);

function requestHealth(port: number, hostHeader: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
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
}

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

await test("server declares the MCP Apps extension", async () => {
  const extensions = (client.getServerCapabilities() as { extensions?: Record<string, { mimeTypes?: string[] }> })?.extensions;
  assert.deepEqual(extensions?.[EXTENSION_ID], { mimeTypes: [RESOURCE_MIME_TYPE] });
});

await test("every embedded resource URI is registered", async () => {
  const { resources } = await client.listResources();
  assert.deepEqual(resources.map((resource) => resource.uri).sort(), [A2UI_URI, APP_URI].sort());
  const { contents } = await client.readResource({ uri: A2UI_URI });
  assert.equal(contents[0].mimeType, A2UI_MIME_TYPE);
  const surface = checkSurface(JSON.parse("text" in contents[0] ? contents[0].text : "[]") as A2uiMessage[]);
  assert.ok(surface.components.has("next"), "the resource is step 1");
});

await test("tools and visibility", async () => {
  const { tools } = await client.listTools();
  const byName = Object.fromEntries(tools.map((tool) => [tool.name, tool]));
  assert.deepEqual(Object.keys(byName).sort(), ["a2ui_action", "open_registration_form", "search_locations"]);
  const ui = (byName.open_registration_form._meta as { ui: { resourceUri?: string; visibility: string[] } }).ui;
  assert.equal(ui.resourceUri, APP_URI);
  assert.deepEqual(ui.visibility, ["model", "app"]);
  const searchUi = (byName.search_locations._meta as { ui: { resourceUri?: string; visibility: string[] } }).ui;
  assert.equal(searchUi.resourceUri, undefined);
  assert.deepEqual(searchUi.visibility, ["app"]);
});

await test("blank search lists the first locations", async () => {
  const result = (await client.callTool({ name: "search_locations", arguments: {} })) as CallToolResult;
  const list = htmlOf(result);
  assert.equal((result.structuredContent as { query: string }).query, "");
  assert.equal(list.match(/data-location=/g)?.length, 8);
  assert.match(list, /data-location="LIS"/);
  assert.match(list, /Lisbon, Portugal \(LIS\)/);
});

await test("typed search filters the list", async () => {
  const result = (await client.callTool({ name: "search_locations", arguments: { query: "lis" } })) as CallToolResult;
  const list = htmlOf(result);
  assert.equal((result.structuredContent as { query: string }).query, "lis");
  assert.match(list, /data-location="LIS"/);
  assert.doesNotMatch(list, /data-location="NYC"/);
});

await test("unknown search is empty", async () => {
  const result = (await client.callTool({ name: "search_locations", arguments: { query: "zzzz" } })) as CallToolResult;
  const list = htmlOf(result);
  assert.match(list, /No locations/);
  assert.doesNotMatch(list, /data-location=/);
});

await test("ui:// resource is a single-file MCP App", async () => {
  const { contents } = await client.readResource({ uri: APP_URI });
  assert.equal(contents.length, 1);
  assert.equal(contents[0].mimeType, RESOURCE_MIME_TYPE);
  const htmlText = "text" in contents[0] ? contents[0].text : "";
  assert.match(htmlText, /<main id="view"><\/main>/);
  assert.doesNotMatch(htmlText, /<script[^>]+src=/, "no external scripts");
  assert.doesNotMatch(htmlText, /<link[^>]+rel="stylesheet"/, "no external stylesheets");
});

await test("open shows step 1", async () => {
  await call("open_registration_form", {});
  assert.match(html, /Step 1 of 3/);
  assert.match(html, /name="name"/);
  assert.match(html, /name="email"/);
  assert.match(html, /id="location-query"/);
  assert.match(html, /id="location-results"/);
  assert.match(html, /data-location="LIS"/);
  assert.equal(formArguments(html).name, "");
  assert.equal(formArguments(html).location, "");
});

await test("step 1 rejects a bad email on the server", async () => {
  await click("Next", { name: "Ada Lovelace", email: "not-an-email" });
  assert.match(html, /Step 1 of 3/);
  assert.match(html, /Enter a valid email/);
  assert.match(html, /value="Ada Lovelace"/);
});

await test("step 1 requires a known location", async () => {
  await click("Next", { email: "ada@example.com" });
  assert.match(html, /Step 1 of 3/);
  assert.match(html, /Pick a location/);
  const rejected = (await client.callTool({
    name: "open_registration_form",
    arguments: { action: "next", step: 1, name: "Ada Lovelace", email: "ada@example.com", location: "NOPE" },
  })) as CallToolResult;
  assert.match(htmlOf(rejected), /Pick a location/);
});

await test("step 1 to step 2", async () => {
  await click("Next", { location: "LIS" });
  assert.match(html, /Step 2 of 3/);
  assert.match(html, /value="Ada Lovelace"/, "name carried in a hidden field");
  assert.equal(formArguments(html).location, "LIS");
  assert.doesNotMatch(html, /class="error">[^<]/);
});

await test("step 2 rejects a past date", async () => {
  await click("Next", { date: "2000-01-01" });
  assert.match(html, /Step 2 of 3/);
  assert.match(html, /Pick today or a later day/);
});

await test("back keeps values", async () => {
  await click("Back", { ticket: "vip", date: tomorrow });
  assert.match(html, /Step 1 of 3/);
  assert.equal(formArguments(html).email, "ada@example.com");
  assert.equal(formArguments(html).location, "LIS");
  assert.match(html, /value="Lisbon, Portugal \(LIS\)"/);
  await click("Next");
  assert.equal(formArguments(html).ticket, "vip");
  assert.equal(formArguments(html).date, tomorrow);
});

await test("step 2 to review", async () => {
  await click("Next", { dietary: ["vegan"], newsletter: true });
  assert.match(html, /Step 3 of 3/);
  assert.match(html, /Ada Lovelace/);
  assert.match(html, />Lisbon, Portugal \(LIS\)</);
  assert.match(html, />VIP</);
  assert.match(html, />Vegan</);
  assert.match(html, />Yes</);
  assert.equal(formArguments(html).confirmed, false);
});

await test("submit needs confirmation", async () => {
  await click("Submit");
  assert.match(html, /Step 3 of 3/);
  assert.match(html, /Confirm the details first/);
  assert.equal(registrations.size, 0);
});

await test("submit stores the registration", async () => {
  const result = await click("Submit", { confirmed: true });
  assert.match(html, /You're registered/);
  assert.equal(registrations.size, 1);
  const [saved] = registrations.values();
  assert.equal(saved.email, "ada@example.com");
  assert.equal(saved.location, "LIS");
  assert.deepEqual(saved.ticket, ["vip"]);
  assert.match(html, /Lisbon, Portugal \(LIS\)/);
  assert.match(html, new RegExp(saved.reference));
  assert.match(JSON.stringify(result.content[0]), new RegExp(saved.reference));
});

await test("submit re-validates every step", async () => {
  const result = (await client.callTool({
    name: "open_registration_form",
    arguments: { action: "submit", name: "", email: "x@example.com", ticket: "vip", date: tomorrow, newsletter: false, confirmed: true },
  })) as CallToolResult;
  assert.match(htmlOf(result), /Name is required/);
  assert.equal(registrations.size, 1);
});

await test("restart clears the form", async () => {
  await click("Register someone else");
  assert.match(html, /Step 1 of 3/);
  assert.equal(formArguments(html).name, "");
  assert.equal(formArguments(html).location, "");
});

// Acts as an A2UI renderer: edits the data model, then forwards a button's action event to a2ui_action.
let surface: A2uiSurface;
async function press(label: string, edits: Record<string, unknown> = {}) {
  Object.assign(surface.data, edits);
  const pressed = [...surface.components.values()].find(
    (component) => component.component === "Button" && surface.components.get(component.child as string)?.text === label,
  );
  assert.ok(pressed, `no ${label} button on the A2UI surface`);
  const event = (pressed.action as { event: { name: string; context: Record<string, unknown> } }).event;
  const context = Object.fromEntries(
    Object.entries(event.context).map(([key, value]) => {
      const path = (value as { path?: string })?.path;
      return [key, path ? surface.data[path.slice(1)] : value];
    }),
  );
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
  html = htmlOf(result);
  surface = a2uiOf(result);
  return result;
}

const titleOf = (current: A2uiSurface) => current.components.get("title")?.text;

await test("A2UI surface completes a registration through a2ui_action", async () => {
  const before = registrations.size;
  surface = a2uiOf((await client.callTool({ name: "open_registration_form", arguments: {} })) as CallToolResult);
  assert.equal(titleOf(surface), "About you");
  assert.deepEqual(surface.data.location, [], "ChoicePicker value is a string array");

  await press("Next", { name: "Grace Hopper", email: "grace@example.com", location: ["NYC"] });
  assert.equal(titleOf(surface), "Your ticket");
  assert.deepEqual(surface.data.location, ["NYC"], "values carry over in the data model");

  await press("Next", { ticket: ["student"], date: `${tomorrow}T00:00:00`, dietary: ["vegetarian"], newsletter: true });
  assert.equal(titleOf(surface), "Review");
  assert.match(html, /New York, United States \(NYC\)/);

  await press("Submit");
  assert.equal(titleOf(surface), "Review");
  assert.match(String(surface.components.get("error")?.text), /Confirm the details first/);

  await press("Submit", { confirmed: true });
  assert.equal(titleOf(surface), "You're registered");
  assert.equal(registrations.size, before + 1);
  const saved = [...registrations.values()].at(-1)!;
  assert.equal(saved.location, "NYC");
  assert.equal(saved.date, tomorrow);
  assert.match(String(surface.components.get("reference")?.text), new RegExp(saved.reference));

  await press("Register someone else");
  assert.equal(titleOf(surface), "About you");
  assert.equal(surface.data.name, "");
});

await test("A2UI shows server errors on the surface", async () => {
  surface = a2uiOf((await client.callTool({ name: "open_registration_form", arguments: {} })) as CallToolResult);
  await press("Next", { name: "Grace Hopper", email: "not-an-email" });
  assert.equal(titleOf(surface), "About you");
  assert.match(String(surface.components.get("error")?.text), /Enter a valid email/);
});

await test("a2ui_action rejects unknown actions", async () => {
  const result = (await client.callTool({ name: "a2ui_action", arguments: { name: "explode" } })) as CallToolResult;
  assert.equal(result.isError, true);
  assert.match(JSON.stringify(result.content), /Unknown action/);
});

await client.close();
http.close();
console.log(`\n${passed} passed`);
