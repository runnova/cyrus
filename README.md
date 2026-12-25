# cyrus-client

A web client for a Cyrus server: contacts, presence, voice and video calls, screen sharing, authorization and blocking.

Live at https://runnova.github.io/cyrus/.

Licensed under the [Mozilla Public License 2.0](LICENSE). Built with Preact, Vite, plain JavaScript and vanilla CSS. No TypeScript, no Tailwind.

The server it was built against lives in a separate repo (`../Runnova Cyrus/cyrus-server`). Nothing here depends on that folder; the client just talks to whatever server URL you give it on the login screen.

## Running it

```sh
npm install
npm run dev      # http://localhost:5173
```

Other scripts:

```sh
npm run build    # production bundle in dist/
npm run preview  # serve dist/ at http://localhost:4173
```

The server address is a field on the login screen and defaults to `http://localhost:8080`. The Cyrus server needs to be running for the client to do anything. In the server repo that's `./cyrus start`.

Browsers only allow microphone access on `https` or `localhost`, so for calling either use the dev server on localhost or put the built app behind TLS.

## Layout

```
index.html
vite.config.js
public/favicon.svg
src/
  main.jsx           entry, mounts App with the stylesheets
  app.jsx            session state, auth vs workspace
  api.js             fetch wrapper for the Cyrus HTTP API
  sse.js             fetch-based SSE client with retry
  storage.js         session, call log and profile cache in localStorage
  contacts.js        chunked contact list stored in keys
  call.js            WebRTC peer connection + signaling state machine
  format.js          small formatting/validation helpers
  components/        AuthScreen, Workspace, Sidebar, Avatar, CallOverlay, Toasts
  pages/             Contacts, Calls, Blocked, Profile
  styles/            base, auth, shell, pages, call
```
