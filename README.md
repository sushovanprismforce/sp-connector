# mcp-type4_1-server

A three-step event registration form, delivered as an MCP App. The server returns HTML for each step, and the same step as an A2UI v0.9 surface for hosts that render A2UI natively.

## Approach

The shell still follows the MCP Apps setup from [Render A2UI Inside an MCP App](https://a2ui.org/guides/a2ui-in-mcp-apps/): one `ui://registration/app` resource (`text/html;profile=mcp-app`), built to a single file with Vite and `vite-plugin-singlefile`, and `App` from `@modelcontextprotocol/ext-apps` for the handshake. The tool results are plain HTML instead of A2UI messages.

- `src/main.ts` puts a step's HTML into `#view`. A button with `data-tool` calls `app.callServerTool` with the form fields, including hidden fields that carry the other steps. The location field calls `search_locations` while the user types and inserts only that list under the field. The app follows the host's light or dark theme.
- Each tool result has a short text summary and the step HTML in `structuredContent` (`{ mimeType: "text/html", html }`). The result has no embedded resource, so the only `ui://` URI is the registered app.
- The server declares the MCP Apps extension, `io.modelcontextprotocol/ui`, in its initialize capabilities.
- Form steps also carry an embedded resource `a2ui://registration/form` with MIME `application/a2ui+json`. Its text is a v0.9 message array (`createSurface`, `updateComponents`, `updateDataModel`) using the Basic Catalog, built in `a2ui.ts`. The block has `annotations.audience: ["user"]` so the JSON stays out of the model's context. Each result creates a new surface. The location field is a filterable `ChoicePicker`, so the A2UI form needs no search calls. `resources/read` on `a2ui://registration/form` returns step 1.
- After a successful submit the app calls `app.updateModelContext` with the reference and the submitted fields. Claude keeps that for the user's next message and does not reply on its own. Each submit replaces the previous context. A rejected submit stays on the form and stores nothing.
- The server uses `registerAppResource` and `registerAppTool` from `@modelcontextprotocol/ext-apps/server`, with `McpServer` from `@modelcontextprotocol/sdk`.

Any host that supports MCP Apps (`ui://` iframes) can show the form. The host does not render the step HTML itself. The app does.

## Tools

`open_registration_form` has visibility `["model", "app"]`, so Claude and the form can both call it. It points at the app with `_meta.ui.resourceUri`. Call it with no arguments to open step 1. The buttons call it again with `action` set to `next`, `back`, `submit`, or `restart`, plus the form fields. Omit `action` or pass `restart` to get an empty step 1.

`a2ui_action` handles button presses from the A2UI surface. The host forwards each A2UI `action` event with `name` (`next`, `back`, `submit`, `restart`), `surfaceId`, `sourceComponentId`, `timestamp`, and `context`, which carries the form values from the surface's data model. It returns the next step in both formats.

`search_locations` has visibility `["app"]`, so only the form calls it. It takes a `query` and searches a fixed list of cities. A blank query returns the first eight. The result is the suggestion list, marked `structuredContent.target = "locations"`, and the app inserts it into the open form.

## Steps

1. **About you** asks for a full name, an email, and a location. Typing in the location field filters the list. The stored value is the location code, such as `LIS`.
2. **Your ticket** asks for a ticket type, an event day (today or later), dietary needs and whether to send event updates.
3. **Review** shows a server-built summary and a "These details are correct" checkbox. **Submit** sends the form.
4. **Confirmation** shows a reference such as `REG-1A2B3C` and a "Register someone else" button.

The server checks each step with zod. If it fails, the same step's HTML comes back with the error in it. This is a normal result, not `isError`. Values from the other steps travel in hidden inputs, so the server keeps no draft. Only a submitted registration is stored, in memory.

## Run

Node 24.

```bash
cd mcp-type4_1-server && npm install
npm run dev            # builds dist/index.html, then serves Streamable HTTP at http://localhost:3777/mcp
```

Set `PORT` to use another port.

## Test

```bash
npm test
```

The test builds the app and starts the server over HTTP. It uses a real MCP client. Each click is read from the returned HTML the way the app reads the form: the button's `data-tool` and the input values. It checks:

- tool visibility, including the app-only location search
- that the `ui://` resource is a single file with no external scripts or styles
- location search, a missing pick, and a code that is not in the list
- server-side errors on each step
- that Back keeps the entered values
- the review summary
- that submit needs the confirmation box
- that a registration is stored on submit and the full form is validated again
- restart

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
