# cyrus-client

Web client for a Cyrus server: contacts, presence, voice and video calls,
group calls, screen sharing, file transfers, push call notifications, app
tokens and OAuth-style sign-in for developer apps.

Live at https://runnova.github.io/cyrus/.

## Running

```sh
npm install
npm run dev      # http://localhost:5173
npm run build    # production bundle in dist/
npm run preview  # serve dist/ at http://localhost:4173
```

The server URL is a field on the login screen. The server itself is
[runnova/cyrus-server](https://github.com/runnova/cyrus-server).

## Notes

- Microphone access needs `https` or `localhost`.
- Settings (devices, noise gate, video quality, sounds, notifications, TURN,
  Sicnorp) live on the Settings page and are saved per device.
- Developers can register up to three apps; other apps sign in through the
  consent screen (`#/authorize?app_id=...&redirect_uri=...`).

## License

MPL-2.0, see [LICENSE](LICENSE). Built with Preact, Vite and plain
JavaScript/CSS.
