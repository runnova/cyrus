# cyrus-client

A web client for a Cyrus server: contacts, presence, voice and video calls, authorization and blocking.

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

## What it does

- **Accounts**: register, log in, log out. The session lives in `localStorage` (`cyrus.session`) and drops itself when the token expires.
- **Live connection**: the server's `/events` SSE stream is read with `fetch` so the `Authorization` header can be sent. An open stream keeps you `ONLINE`; events drive invites, signaling and disconnects.
- **Contacts**: saved in your own Cyrus key space as JSON chunks under `contacts/0`, `contacts/1`, … (500 byte value cap per key), so the list follows the account. Avatar and display name are cached locally and refreshed from `GET /users/{username}` on load, every two minutes while the tab is visible, and after a call starts or ends.
- **Presence**: online / away / offline plus a short text, editable on the profile page.
- **Calls**: one-to-one voice and video over WebRTC (video calls get remote video full screen, a local preview and a camera toggle), with the Cyrus server passing the offer, answer and ICE candidates as `signal` events. Calls go through the call card in the bottom right corner (accept, decline, mute, hang up). Call history is local to the browser (`cyrus.calllog`).
- **Authorization**: people you've let in are managed from a contact card. Calling someone requires that they have authorized you.
- **Blocking**: blocking someone also removes them from your authorized list and cuts any connection. The Blocked page lists and unblocks.
- **Profile**: display name, avatar URL, banner URL, accent color (recolors the shell), presence status and text. Stored as `profile/*` keys on the server.

## Things worth knowing

- The server allows one pending or accepted connection per user, so a second call on either side fails as busy. If an invite arrives while you're busy the client removes it on the server straight away.
- Declining an invite uses `DELETE /connections/{id}` instead of `/reject/{id}`: `/reject` sends no event to the caller, but a delete does, so the caller sees the ring stop.
- The server has no endpoint to list connections. If the tab reloads mid-call the call is lost (the other side gets `disconnected`), and the call log is only what this browser saw.
- `user_lists/authorized` and `user_lists/blocked` are read-only in the key API; the client only changes them through `/authorize` and `/block`.
- The server rate limits per user (for example 25 calls an hour to `/connect`, 30 a minute to `/users/{username}`). Repeated errors will show up as toasts; a long enough cooldown suspends the account's requests until the server restarts.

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
