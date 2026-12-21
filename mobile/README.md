# Project Connect — iOS & Android app

Expo (React Native 0.88, SDK 58) app for iPhone and Android, using the same API as the web app in the folder above.

## Try it on your phone (about 10 minutes)

You need: Node 22.13+ (required by Expo SDK 58), the **Expo Go** app on your phone (App Store / Play Store), and your phone and computer on the **same Wi-Fi**.

1. **Start the backend** (from the project root, one folder up):
   ```bash
   npm install
   cp .env.example .env          # set AUTH_SECRET
   npm run db:reset              # database + 200 test users with placeholder photos
   npm run dev -- -H 0.0.0.0     # listen on your network, not just localhost
   ```
2. **Find your computer's local IP** — macOS: `ipconfig getifaddr en0`; Windows: `ipconfig` (IPv4 Address). Example: `192.168.1.20`.
3. **Point the app at it**:
   ```bash
   cd mobile
   npm install
   cp .env.example .env
   # edit .env → EXPO_PUBLIC_API_URL=http://192.168.1.20:3000
   ```
4. **Run it**:
   ```bash
   npx expo start
   ```
   Scan the QR code with your iPhone Camera (or with Expo Go on Android). The app opens in Expo Go.
5. Sign in with `aanya@demo.local` / `Demo!2026`, or create a new account to see onboarding.

If the app can't reach the server: check both devices are on the same Wi-Fi, the IP in `mobile/.env` is right, and your firewall allows port 3000.

## Commands

| Command | What it does |
|---|---|
| `npx expo start` | Dev server (scan the QR with Expo Go) |
| `npm run typecheck` | TypeScript check |
| `npm run export:web` | Web build for previews (`dist/`) — not the main target |

## Structure

```
src/app/            screens (Expo Router — every file is a route)
  (tabs)/           Discover, Likes, Matches, Messages, Profile
  onboarding.tsx    one question per screen, 17 steps, resumable
  profile/[id]      immersive profile sheet
  compatibility/[id]  per-factor breakdown
  match.tsx         the match moment
  chat/[id]         conversation
  date/[matchId], report, premium, safety, settings, preferences, edit-profile, photos, notifications
src/components/     design system: Arc, Button, Icon set, CardDeck, DiscoveryCard, PhotoGrid, PoleSlider, BottomSheet…
src/theme/          tokens (light + dark), ThemeProvider (System / Light / Dark)
src/lib/            API client with token refresh, auth, haptics, push registration
```

Constants (interests, intents, personality questions, report reasons) are imported from `../src/lib/constants.ts`, so the app and server never drift.

## Building for the stores

Uses EAS (Expo's build service; no Mac needed for iOS builds):

```bash
npx eas-cli@latest login
npx eas-cli@latest init            # links the project; also enables push tokens
npx eas-cli@latest build --profile preview --platform all   # installable test builds
```

You'll need an Apple Developer Program membership and a Google Play Console account. Before store submission see the checklist in `../docs/STATUS.md`.

## What's real and what isn't yet

Working against the real API: sign-up and sign-in (with secure token storage and refresh), onboarding, photo upload with crop and quality hints, discovery with gestures and haptics, profile sheet, compatibility breakdown, likes, mutual matching with the match moment, chat (polling every 4 s), date planner, report, block, unmatch, Safety Center, preferences, privacy and notification settings, appearance (System/Light/Dark), Premium (mock checkout), account deletion.

Not yet: realtime chat and typing indicators, photos/voice/GIFs in chat, store billing, selfie liveness capture, profile boost and travel mode, Google/Apple sign-in. See `../docs/STATUS.md`.

## Expo SDK 58 (December 2026)

The app moved from SDK 57 to SDK 58 (React Native 0.88, React 19.3) to clear security advisories in the router and build tools. `npm audit` now reports none.
- **Gesture Handler 3:** the swipe cards still use the builder API (`Gesture.Pan()`…), which version 3 keeps but marks as deprecated. Move them to the hook API (`usePanGesture`…) in a later change, tested on a phone.
- **Custom tab bar:** Expo Router 58 passes `emitter` and `navigateToTab(routeKey)` instead of `navigation`. See `src/components/TabBar.tsx`.
- **Strict React Native types:** refs use instance types (`ScrollViewInstance`, `TextInputInstance`).
- **Kept as in SDK 57:** web routes in one bundle (`asyncRoutes.web: false`) and no R8 shrinking of Android release builds (`expo-build-properties`, `enableMinifyInReleaseBuilds: false`), because WebRTC calls can break under R8 without extra keep rules. Turn R8 on later with a tested build.
- **Pinned patched versions** (`overrides` in package.json): minimatch 11 for `@expo/fingerprint`, and css-select 7 / css-what 8 for react-native-svg (only its CSS module, which the app doesn't import).
- **Expo Go:** the store version of Expo Go supports only one SDK at a time. Use a development build (`eas build --profile development`) for phone testing.
- **iOS 27:** apps can be resized, so the portrait lock may not apply in every window size.
