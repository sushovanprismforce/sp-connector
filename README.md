# mcp-type4_1-server

A three-step event registration form over MCP. Every UI result is an A2UI v1.0 surface. Tools link to it two ways: an `a2ui://` layout for A2UI hosts, and a `ui://` MCP App for MCP Apps hosts such as Gemini.

## Approach

- **MCP App (`ui://`)**: `ui://registration/app` (`text/html;profile=mcp-app`) is one file, built with Vite and `vite-plugin-singlefile`, following [Render A2UI Inside an MCP App](https://a2ui.org/guides/a2ui-in-mcp-apps/). `App` from `@modelcontextprotocol/ext-apps` does the handshake. The bundle includes the A2UI renderer (`@a2ui/lit`, `@a2ui/web_core`), so the host does not need one.
- **A2UI layouts (`a2ui://`)**: `a2ui://registration/form` and `a2ui://registration/locations` are served as `application/a2ui+json` under the [A2UI MCP extension](https://a2ui.org/specification/v1_0/) (`org.a2ui/ui`). `resources/read` returns a valid surface for each. The surfaces are built in `a2ui.ts` as v1.0 messages (`createSurface`, `updateComponents`, `updateDataModel`) with the v1.0 Basic Catalog. Bindings use `{"@path": "/field"}`, and titles are Markdown headings because v1.0 `Text` variants are only `caption` and `body`.
- **Tool linkage**: each form tool sets two pointers in `tools/list`. `_meta["org.a2ui/ui"]` holds the `a2ui://` URI, `mimeType`, and `visibility`. `_meta.ui` holds `resourceUri: "ui://registration/app"` and `visibility`, which MCP Apps hosts read. The `ui` pointer is never an `a2ui://` URI, because the spec forbids that for MCP Apps hosts.
- **Capabilities**: `initialize` declares the `org.a2ui/ui` and `io.modelcontextprotocol/ui` extensions and the `resources` capability.
- **Tool results**: each carries a short text summary and the A2UI messages in an embedded resource (`annotations.audience: ["user"]`, so the JSON stays out of the model's context). There is no `structuredContent` and no HTML. Each result is a complete surface, so it sets `_meta["org.a2ui/ui"].resourceUri` to `[]`. That stops A2UI hosts from hydrating the tool's template on top of it. The MCP App gets the same result and renders the A2UI messages.
- **Button presses**: the view forwards each A2UI action to the server. Form steps go to `a2ui_action`, and the location search goes to `search_locations`. The view chooses a location itself by setting the `/location` and `/locationText` paths in the data model.
- After a successful submit the app calls `app.updateModelContext` with the reference and the submitted fields. Claude keeps that for the user's next message and does not reply on its own. Each submit replaces the previous context. A rejected submit stays on the form and stores nothing.

Hosts without an MCP Apps or A2UI renderer show only the text summary.

## Tools

`open_registration_form` has visibility `["model", "app"]`, so Claude and the form can both call it. It links to `a2ui://registration/form` and `ui://registration/app`. Call it with no arguments to open step 1. The form's buttons call it with `action` set to `next`, `back`, `submit`, or `restart`, plus the form values. Omit `action` or pass `restart` to get an empty step 1.

`a2ui_action` handles button presses from the form's A2UI surface. It is a reserved A2UI transport tool, so it has visibility `["app"]` and no layout of its own. The view forwards each A2UI `action` event as `name` (`next`, `back`, `submit`, `restart`) and `context`, which carries the form values from the surface's data model. It returns the next step as an A2UI surface. Other names return `isError`.

`search_locations` has visibility `["model", "app"]` and links to `a2ui://registration/locations` and `ui://registration/app`, so Claude and the form can both call it. It takes a `query` and searches a fixed list of cities. A blank query returns the first eight. The result is an A2UI list with one button per match. Choosing a button sets the form's location.

## Steps

1. **About you** asks for a full name and an email. The location is found by typing a query and pressing **Search locations**, then choosing a match. The stored value is the location code, such as `LIS`.
2. **Your ticket** asks for a ticket type, an event day (today or later), dietary needs and whether to send event updates.
3. **Review** shows a server-built summary and a "These details are correct" checkbox. **Submit** sends the form.
4. **Confirmation** shows a reference such as `REG-1A2B3C` and a "Register someone else" button.

The server checks each step with zod. If a check fails, the same step comes back with an `Error:` line on the surface. This is a normal result, not `isError`. The form's values live in the A2UI data model, and each button sends them, so the server keeps no draft. Only a submitted registration is stored, in memory.

## Run

Node 24.

```bash
cd mcp-type4_1-server && npm install
npm run build          # builds dist/index.html, which the ui:// resource serves
npm start              # Streamable HTTP at http://localhost:3777/mcp
```

Set `PORT` to use another port.

## Test

```bash
npm test
```

The test builds the app and starts the server over HTTP. It uses a real MCP client and acts as the view: it applies edits to each surface's data model, then forwards the button's action the way `src/main.ts` does. It checks:

- that the server declares `org.a2ui/ui` and `io.modelcontextprotocol/ui`, and the `resources` capability
- that every resource resolves: `ui://` as an MCP App and `a2ui://` as `application/a2ui+json`
- that each form tool links `_meta.ui.resourceUri` to `ui://` and `_meta["org.a2ui/ui"].resourceUri` to `a2ui://`, with the right visibility, and that `a2ui_action` is app-only
- that the `ui://` resource is a single file with no external scripts or styles
- that no tool result carries HTML or `structuredContent`, and that each is a self-contained surface
- location search, a missing pick, and a code that is not in the list
- server-side errors on each step
- that Back keeps the entered values
- the review summary
- that submit needs the confirmation box
- that a registration is stored on submit and the full form is validated again
- restart
- that `a2ui_action` rejects unknown and view-only action names

## Try it in an MCP Apps host

The `ext-apps` repository has a reference host, [`examples/basic-host`](https://github.com/modelcontextprotocol/ext-apps/tree/main/examples/basic-host):

```bash
git clone https://github.com/modelcontextprotocol/ext-apps.git
cd ext-apps/examples/basic-host && npm install
SERVERS='["http://localhost:3777/mcp"]' npm run start   # http://localhost:8080
```

Pick `open_registration_form` and press **Call Tool**. The form renders inside the host's sandboxed iframe.

## Pinned versions

- `@modelcontextprotocol/ext-apps` 1.7.5. This is the last line that pairs with `@modelcontextprotocol/sdk` 1.x, which the guide's server code imports. Version 2.x moves to `@modelcontextprotocol/server`.
- `@modelcontextprotocol/sdk` 1.32.2
- `@a2ui/lit` 0.17.0, `@a2ui/web_core` 0.17.0, `@a2ui/markdown-it` 0.2.5, `lit` 3.3.3. These render the A2UI v1.0 surfaces in the view. `@a2ui/web_core/v1_0` provides the processor and the Basic Catalog, and `@a2ui/lit` provides `<a2ui-surface>`.
