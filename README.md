# cyrus-client

A web client for a Cyrus server: contacts, presence, voice and video calls, screen sharing, authorization and blocking, app tokens, and developer apps with OAuth-style sign-in for other apps.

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

The server address is a field on the login screen and defaults to `https://darkdot.rotur.page`. The Cyrus server needs to be running for the client to do anything. In the server repo that's `./cyrus start`.

Settings live in the client: the accent color and the "Always use TURN" toggle are in Profile, and the Apps page creates and revokes app tokens (subtokens scoped to `read`, `write`, `social` and `realtime` that die with the session). The Apps page also lists the developer apps you signed in to through a consent screen and lets you revoke them. The TURN toggle, the "Call notifications" toggle, the Sicnorp message and its "Auto Sicnorp" toggle are saved on this device in localStorage.

### Sicnorp

Profile has a "Sicnorp message" card for recording a clip of up to 10 seconds. When a call rings, the third button on the incoming overlay (blue, `#4d1ae4`) is **Sicnorp**: with a clip saved the call connects, plays the clip to the caller and hangs up when it ends; with no clip it just hides the call without answering. Turning on **Auto Sicnorp** does the same thing on its own after 30 seconds of an unanswered call.

### Call notifications

Profile has a "Call notifications" switch: it registers the service worker (`public/sw.js`) and asks the browser for a push subscription, then the server keeps it (see the server README). When someone calls or offers a file transfer while Cyrus is closed, the browser shows a system notification with **Accept** and **Decline** buttons. Accept opens (or focuses) Cyrus and joins the call; Decline rejects the invite right from the notification, without opening the app, using the session the client mirrors to IndexedDB for the service worker. The server pushes every invite, open app or not: the service worker only shows the notification when no Cyrus window is visible and no notification for that connection is already on screen. If the app is open but in a background tab, the invite arrives over SSE and the client shows the same notification locally (and skips it if the push already did). Notifications need a secure context (https or localhost) and a browser with the Push API.

### Developer page and sign-in

The Developer page registers up to 3 apps with the server (`/dev/apps`): a name, optional icon URL, a public app ID, redirect URIs (one per line: `https://...`, or `http://` on localhost) and an "Allow signing in from localhost" toggle that accepts any `http://localhost` / `http://127.0.0.1` port while on. Each app card shows everyone who signed in to it with their permissions, sign-in and last-used times, and Ban / Unban actions (banning revokes their tokens).

Apps send people to the client's consent screen with the app ID, redirect URI, permissions, optional state and optional PKCE challenge:

```text
https://runnova.github.io/cyrus/#/authorize?app_id=<id>&redirect_uri=<uri>&perms=read,realtime&state=<state>&code_challenge=<S256>&code_challenge_method=S256
```

Plain query parameters (`?app_id=...&redirect_uri=...`) work too, and `?server=<url>` picks another server. The screen checks the request with the server (`POST /oauth/request`), shows the app's name, icon, owner and each permission with its description (you can untick any, never add), and on Allow returns to the app with `?code=...&state=...` (`POST /oauth/authorize`). Deny returns `?error=access_denied&state=...`. If nobody is logged in, the login screen appears first and the consent screen follows. The client never handles the code exchange: the app does that itself with `POST /oauth/token` against the server (see the server README for the full flow).

Browsers only allow microphone access on `https` or `localhost`, so for calling either use the dev server on localhost or put the built app behind TLS.

## Layout

```
index.html
vite.config.js
public/favicon.svg
public/sw.js         service worker: push notifications, click actions, resubscribe
src/
  main.jsx           entry, mounts App with the stylesheets
  app.jsx            session state, auth vs workspace
  api.js             fetch wrapper for the Cyrus HTTP API
  sse.js             fetch-based SSE client with retry
  storage.js         session, call log and profile cache in localStorage
  contacts.js        chunked contact list stored in keys
  call.js            WebRTC peer connection + signaling state machine
  push.js            push subscription, service worker messaging, local notifications
  format.js          small formatting/validation helpers
  perms.js           app permission labels and ordering
  components/        AuthScreen, ConsentScreen, Workspace, Sidebar, Avatar, CallOverlay, Toasts
  pages/             Contacts, Calls, Transfers, Blocked, Apps, Developer, Profile
  styles/            base, auth, shell, pages, call
```
