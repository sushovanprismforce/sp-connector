// Event registration as an MCP App. Tool results carry the step as HTML in structuredContent
// for the MCP App, and as an A2UI v0.9 surface in an application/a2ui+json content block.
import fs from "node:fs";
import { randomUUID } from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";
import cors from "cors";
import express from "express";
import {
  EXTENSION_ID,
  RESOURCE_MIME_TYPE,
  registerAppResource,
  registerAppTool,
} from "@modelcontextprotocol/ext-apps/server";
import { createMcpExpressApp } from "@modelcontextprotocol/sdk/server/express.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { A2UI_ACTIONS, A2UI_MIME_TYPE, A2UI_URI, a2uiStep, type A2uiActionName } from "./a2ui.js";
import {
  DIETARY,
  HTML_MIME_TYPE,
  TICKETS,
  emptyForm,
  locationListHtml,
  stepHtml,
  type FormValues,
  type Step,
} from "./html.js";
import { locationByCode, searchLocations } from "./locations.js";

export const APP_URI = "ui://registration/app";
export const BUNDLE_PATH = fileURLToPath(
  new URL("./dist/index.html", import.meta.url),
);

export interface Registration extends FormValues {
  reference: string;
  submittedAt: string;
}

export const registrations = new Map<string, Registration>();

const today = () => new Date().toISOString().slice(0, 10);
const text = (value: unknown) =>
  typeof value === "string" ? value.trim() : "";
const list = (value: unknown) =>
  Array.isArray(value)
    ? value.map((item) => text(item)).filter(Boolean)
    : text(value)
      ? [text(value)]
      : [];
const flag = (value: unknown) => value === true || value === "true";

const aboutYou = z.object({
  name: z.string().trim().min(1, "Name is required"),
  email: z.email("Enter a valid email"),
  location: z
    .string()
    .refine((code) => locationByCode(code) !== undefined, "Pick a location"),
});

const ticket = z.object({
  ticket: z
    .array(z.enum(TICKETS.map((t) => t.value)))
    .length(1, "Pick one ticket type"),
  date: z.iso
    .date("Pick a valid day")
    .refine((d) => d >= today(), "Pick today or a later day"),
  dietary: z.array(z.enum(DIETARY.map((d) => d.value))),
  newsletter: z.boolean(),
});

const fullForm = aboutYou.extend(ticket.shape).extend({
  confirmed: z.literal(true, "Confirm the details first"),
});

const STEP_SCHEMAS = { 1: aboutYou, 2: ticket } as const;

// Lenient on input so bad values come back inside the form, not as a protocol error.
const choice = z.union([z.string(), z.array(z.string())]).optional();
const flagArg = z.union([z.boolean(), z.string()]).optional();
const fields = {
  name: z.string().optional(),
  email: z.string().optional(),
  location: z.string().optional(),
  ticket: choice,
  date: z.string().optional(),
  dietary: choice,
  newsletter: flagArg,
  confirmed: flagArg,
};

const readForm = (args: Record<string, unknown>): FormValues => ({
  name: text(args.name),
  email: text(args.email),
  location: text(args.location),
  ticket: list(args.ticket),
  date: text(args.date),
  dietary: list(args.dietary),
  newsletter: flag(args.newsletter),
  confirmed: flag(args.confirmed),
});
const firstError = (error: z.ZodError) =>
  error.issues[0]?.message ?? "Invalid input";

// The HTML goes only in structuredContent, the MCP Apps field for UI data. An embedded
// ui:// resource would point hosts at a URI that resources/read cannot resolve.
function result(
  summary: string,
  html: string,
  locationSearch?: { query: string },
): CallToolResult {
  const structuredContent = locationSearch
    ? {
        mimeType: HTML_MIME_TYPE,
        html,
        target: "locations" as const,
        query: locationSearch.query,
      }
    : { mimeType: HTML_MIME_TYPE, html };
  return {
    content: [{ type: "text", text: summary }],
    structuredContent,
  };
}

interface Outcome {
  summary: string;
  step: Step | "done";
  form: FormValues;
  error?: string;
  reference?: string;
}

function showStep(step: Step, form: FormValues): Outcome {
  const shown = step === 3 ? form : { ...form, confirmed: false };
  return { summary: `Registration form, step ${step} of 3.`, step, form: shown };
}

function runRegistration(
  action: A2uiActionName | undefined,
  step: number | undefined,
  raw: Record<string, unknown>,
): Outcome {
  if (!action || action === "restart") return showStep(1, emptyForm());
  const form = readForm(raw);
  if (action === "back") return showStep(step === 3 ? 2 : 1, form);
  if (action === "submit") {
    const parsed = fullForm.safeParse(form);
    if (!parsed.success) {
      const error = firstError(parsed.error);
      return { summary: `Submit: ${error}`, step: 3, form, error };
    }
    const saved = { ...parsed.data, name: parsed.data.name.trim() };
    const reference = `REG-${randomUUID().slice(0, 6).toUpperCase()}`;
    registrations.set(reference, {
      ...saved,
      reference,
      submittedAt: new Date().toISOString(),
    });
    return {
      summary: `Registration ${reference} submitted for ${saved.name}.`,
      step: "done",
      form: saved,
      reference,
    };
  }
  const current = step === 2 ? 2 : 1;
  const parsed = STEP_SCHEMAS[current].safeParse(form);
  if (!parsed.success) {
    const error = firstError(parsed.error);
    return { summary: `Step ${current}: ${error}`, step: current, form, error };
  }
  return showStep((current + 1) as Step, form);
}

// The A2UI block is for the renderer only, so the raw JSON stays out of the model's context.
function respond(outcome: Outcome): CallToolResult {
  const extras = { error: outcome.error, reference: outcome.reference };
  const html = stepHtml(outcome.step, outcome.form, extras);
  return {
    content: [
      { type: "text", text: outcome.summary },
      {
        type: "resource",
        resource: {
          uri: A2UI_URI,
          mimeType: A2UI_MIME_TYPE,
          text: JSON.stringify(a2uiStep(outcome.step, outcome.form, extras)),
        },
        annotations: { audience: ["user"] },
      },
    ],
    structuredContent: { mimeType: HTML_MIME_TYPE, html },
  };
}

// A2UI ChoicePicker values are string arrays, and DateTimeInput may add a time.
function fromA2uiContext(context: Record<string, unknown>): Record<string, unknown> {
  const location = Array.isArray(context.location) ? context.location[0] : context.location;
  const date = typeof context.date === "string" ? context.date.slice(0, 10) : context.date;
  return { ...context, location, date };
}

export function createServer(): McpServer {
  const server = new McpServer(
    { name: "registration-html-mcp-app-1", version: "1.0.0" },
    {
      capabilities: {
        extensions: { [EXTENSION_ID]: { mimeTypes: [RESOURCE_MIME_TYPE] } },
      },
    },
  );

  registerAppResource(
    server,
    "Registration MCP App",
    APP_URI,
    {
      description:
        "Self-contained MCP App that renders HTML returned by the registration tools.",
      mimeType: RESOURCE_MIME_TYPE,
    },
    async () => ({
      contents: [
        {
          uri: APP_URI,
          mimeType: RESOURCE_MIME_TYPE,
          text: fs.readFileSync(BUNDLE_PATH, "utf8"),
        },
      ],
    }),
  );

  registerAppTool(
    server,
    "open_registration_form",
    {
      title: "Open Event Registration",
      description:
        "Opens a three-step event registration form. Call it with no arguments. " +
        "The form itself calls this tool again to move between steps and to submit. " +
        "Step 1 includes a location chosen from the list.",
      inputSchema: {
        action: z
          .enum(["next", "back", "submit", "restart"])
          .optional()
          .describe("Omit to open step 1. The form sets this."),
        step: z
          .union([z.literal(1), z.literal(2), z.literal(3)])
          .optional()
          .describe("The step the click came from."),
        ...fields,
      },
      _meta: { ui: { resourceUri: APP_URI, visibility: ["model", "app"] } },
    },
    async ({ action, step, ...raw }) => respond(runRegistration(action, step, raw)),
  );

  server.registerResource(
    "Registration A2UI surface",
    A2UI_URI,
    {
      description: "A2UI v0.9 surface for step 1 of the registration form, using the Basic Catalog.",
      mimeType: A2UI_MIME_TYPE,
    },
    async () => ({
      contents: [
        {
          uri: A2UI_URI,
          mimeType: A2UI_MIME_TYPE,
          text: JSON.stringify(a2uiStep(1, emptyForm())),
        },
      ],
    }),
  );

  server.registerTool(
    "a2ui_action",
    {
      title: "A2UI Action",
      description:
        "Handles button actions from the registration form's A2UI surface. The host forwards these; " +
        "the name is next, back, submit, or restart, and context carries the form values.",
      inputSchema: {
        name: z.string().describe("The A2UI action name."),
        surfaceId: z.string().optional(),
        sourceComponentId: z.string().optional(),
        timestamp: z.string().optional(),
        context: z.record(z.string(), z.unknown()).optional(),
      },
    },
    async ({ name, context = {} }) => {
      if (!(A2UI_ACTIONS as readonly string[]).includes(name)) {
        return {
          content: [{ type: "text", text: `Unknown action "${name}". Use next, back, submit, or restart.` }],
          isError: true,
        };
      }
      const { step, ...raw } = fromA2uiContext(context);
      return respond(runRegistration(name as A2uiActionName, Number(step) || undefined, raw));
    },
  );

  registerAppTool(
    server,
    "search_locations",
    {
      title: "Search Locations",
      description:
        "Searches the location list for the registration form. The form calls this as the user types. " +
        "A blank query returns the first locations. The result is the suggestion list, not a new page.",
      inputSchema: {
        query: z
          .string()
          .optional()
          .describe("Text typed into the location field."),
      },
      _meta: { ui: { visibility: ["app"] } },
    },
    async ({ query = "" }) => {
      const matches = searchLocations(query);
      const summary =
        matches.length === 0
          ? "No locations."
          : `${matches.length} location${matches.length === 1 ? "" : "s"}.`;
      return result(summary, locationListHtml(query), { query });
    },
  );

  return server;
}

// Local servers only accept localhost, 127.0.0.1, and [::1]. A Vercel request
// carries the deployment hostname, so that check answers 403 before /health.
function expressOptions(): { host?: string; allowedHosts?: string[] } {
  if (process.env.VERCEL) return { host: "0.0.0.0" };
  const configured = (process.env.ALLOWED_HOSTS ?? "")
    .split(",")
    .map((host) => host.trim())
    .filter(Boolean);
  if (configured.length === 0) return {};
  return { allowedHosts: ["localhost", "127.0.0.1", "[::1]", ...configured] };
}

export function createHttpApp(): ReturnType<typeof express> {
  const app = createMcpExpressApp(expressOptions());
  app.use(cors({ exposedHeaders: ["Mcp-Session-Id"] }));
  app.get("/health", (_req, res) => {
    res.json({ status: "ok" });
  });
  app.post("/mcp", async (req, res) => {
    const server = createServer();
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
    });
    res.on("close", () => {
      transport.close();
      server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  });
  app.all("/mcp", (_req, res) => {
    res
      .status(405)
      .json({
        jsonrpc: "2.0",
        error: { code: -32000, message: "Method not allowed." },
        id: null,
      });
  });
  return app;
}

const app = createHttpApp();
export default app;

async function main() {
  if (!process.env.VERCEL && !fs.existsSync(BUNDLE_PATH)) {
    throw new Error(`Missing ${BUNDLE_PATH}. Run "npm run build" first.`);
  }

  const port = Number(process.env.PORT ?? 3777);
  app.listen(port, () =>
    console.log(`MCP server on http://localhost:${port}/mcp`),
  );
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
