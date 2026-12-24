# KidTube Platform — Complete Technical Documentation

> **Last Updated:** 2026-12-24  
> **Repository:** `https://github.com/Pravin98651/Kidtube.git`  
> **Latest Commit Documented:** `362cca7` (`fix: block Watch on YouTube and external redirects on Android WebView`)

This document is the complete technical reference and onboarding guide for the **KidTube** codebase. Every section reflects the **actual source code, configuration files, and dependencies** in the repository.

---

## Table of Contents

1. [Project Overview](#1-project-overview)
2. [Technology Stack](#2-technology-stack)
3. [System Architecture & Design Patterns](#3-system-architecture--design-patterns)
4. [Architectural Layers & Responsibilities](#4-architectural-layers--responsibilities)
5. [Cross-Tier Communication & Integrations](#5-cross-tier-communication--integrations)
6. [Major Components & Modules](#6-major-components--modules)
7. [End-to-End Execution Flows & Sequence Diagrams](#7-end-to-end-execution-flows--sequence-diagrams)
8. [Implementation Decisions & Key Configurations](#8-implementation-decisions--key-configurations)
9. [Complete API Reference](#9-complete-api-reference)
10. [Database Schema (Cloud Firestore)](#10-database-schema-cloud-firestore)
11. [Repository Folder Structure](#11-repository-folder-structure)
12. [Feature Implementation Status Matrix](#12-feature-implementation-status-matrix)
13. [Security, Authentication, Authorization & Error Handling](#13-security-authentication-authorization--error-handling)
14. [Setup, Configuration, Running, Testing & Deployment](#14-setup-configuration-running-testing--deployment)
15. [Known Limitations, Technical Debt & Future Improvements](#15-known-limitations-technical-debt--future-improvements)

---

## 1. Project Overview

**KidTube** is a three-tier, whitelist-only video platform built for parental control over YouTube content. Instead of relying on YouTube's recommendation algorithm, a parent curates approved channels per child profile, sets screen-time and bedtime rules, toggles Shorts and an optional math-challenge "Educational Tollbooth," and monitors watch history. The child app presents a familiar YouTube-style interface (Home feed with Shorts shelf, vertical Shorts player, Watch screen with Up Next, Subscriptions, and You/History) while restricting playback exclusively to approved channels and blocking navigation out to external YouTube pages.

---

## 2. Technology Stack

### 2.1 Backend API (`backend/`)
| Category | Technology / Package | Version | Role |
|---|---|---|---|
| Runtime | Node.js (CommonJS) | ≥ 18 | Server runtime |
| Web Framework | `express` | `^5.2.1` | REST API routing & middleware |
| CORS | `cors` | `^2.8.6` | Origin-filtered cross-origin access |
| Env Config | `dotenv` | `^17.4.2` | Loads `.env` configuration |
| Auth (JWT) | `jsonwebtoken` | `^9.0.3` | Signs & verifies 365-day child-device JWTs |
| Database / Auth Admin | `firebase-admin` | `^13.10.0` | Firestore access & Firebase ID token verification |
| YouTube API | `googleapis` | `^172.0.0` | YouTube Data API v3 (`channels`, `search`, `playlistItems`, `videos`) |
| HTTP / Auth Utility | `axios`, `google-auth-library` | `^1.16.1`, `^10.6.2` | Listed in `package.json` (not directly imported in `src/`) |
| AI Moderation (Unused) | `@tensorflow/tfjs`, `nsfwjs`, `jpeg-js` | `^4.22.0`, `^4.3.0`, `^0.4.4` | Installed in `package.json` but **not imported or executed** in `src/` |

### 2.2 Parent Dashboard (`parent-dashboard/`)
| Category | Technology / Package | Version | Role |
|---|---|---|---|
| Framework | `next` (App Router) | `14.1.0` | React web app & routing |
| Language | TypeScript | `^5` | Type safety (`next-env.d.ts`, `.ts/.tsx`) |
| UI Library | `react`, `react-dom` | `^18` | Component rendering |
| Styling | `tailwindcss`, `postcss`, `autoprefixer` | `^3.3.0`, `^8`, `^10.0.1` | Utility-first styling with dark mode classes |
| Auth Client | `firebase` (Auth SDK) | `^12.13.0` | Parent Email/Password & Google Sign-In |
| OAuth Provider | `@react-oauth/google` | `^0.13.5` | Wraps root layout (`layout.tsx`), unused by `login/page.tsx` |
| Linting | `eslint`, `eslint-config-next` | `^8`, `14.1.0` | Static code linting |

### 2.3 Child App (`child-app/`)
| Category | Technology / Package | Version | Role |
|---|---|---|---|
| Framework | `expo` | `~56.0.4` | Cross-platform React Native toolchain (Android, iOS, Web) |
| UI Runtime | `react`, `react-native`, `react-native-web` | `19.2.3`, `0.85.3`, `^0.21.2` | Mobile & web UI |
| Language | TypeScript (`strict: true`) | `~6.0.3` | Static typing |
| Icons | `@expo/vector-icons` (`Ionicons`, `MaterialIcons`) | `^15.1.1` | Vector icons across UI |
| Storage | `@react-native-async-storage/async-storage` | `2.2.0` | Token, offline video cache, daily screen-time persistence |
| Video Player (Native) | `react-native-youtube-iframe` + `react-native-webview` | `^2.4.1`, `^13.16.1` | Embedded YouTube player inside locked-down Android/iOS WebView |
| Video Player (Web) | Native HTML `<iframe>` | Browser built-in | Direct YouTube embed with `autoplay=1`, `fs=1`, `enablejsapi=1` |
| Updates | `expo-updates` | `~56.0.17` | Over-the-Air (OTA) JS updates on `production` channel |
| Unused Deps | `@react-native-firebase/{app,auth,firestore,messaging}`, `firebase` | `^24.0.0`, `^12.13.0` | Present in `package.json` but **not imported** in app source |

### 2.4 Infrastructure, Automation & External Services
- **Cloud Database & Identity:** Google Firebase (Cloud Firestore + Firebase Authentication)
- **Video Data & Playback:** YouTube Data API v3 & YouTube Embed Player
- **Backend Hosting:** Render (`https://kidtube-almy.onrender.com`)
- **Dashboard Hosting:** Vercel (`https://kidtube-dun.vercel.app`)
- **Mobile Builds & OTA:** Expo Application Services (EAS Build & EAS Update, project ID `79c7f299-ef75-487f-a70d-01746794bec5`)
- **Scheduled Jobs:** GitHub Actions (`.github/workflows/nightly-sync.yml`, daily at `02:00 UTC`)
- **Local Tunneling Helper:** `backend/tunnel.js` (`localtunnel` on port `8080`)

---

## 3. System Architecture & Design Patterns

### 3.1 High-Level System Architecture

```mermaid
flowchart TB
    subgraph Clients["Client Tier"]
        PD["Parent Dashboard<br/>(Next.js 14 on Vercel)<br/>https://kidtube-dun.vercel.app"]
        CA["Child App<br/>(Expo / RN on Android, iOS, Web)<br/>EAS APK + OTA Updates"]
    end

    subgraph Automation["Automation"]
        GHA["GitHub Actions Cron<br/>(02:00 UTC daily)"]
    end

    subgraph Backend["Backend Tier (Render)"]
        API["Express 5 API Server<br/>https://kidtube-almy.onrender.com"]
        CACHE["In-Memory Feed Cache<br/>(60s TTL Map)"]
        AUTH["Dual-Strategy Auth Middleware<br/>(Firebase ID Token -> JWT)"]
    end

    subgraph External["External Services & Storage"]
        FBA["Firebase Authentication<br/>(Parent Accounts)"]
        FS["Cloud Firestore<br/>(accounts, users, channels, videos)"]
        YTAPI["YouTube Data API v3<br/>(search, channels, playlistItems, videos)"]
        YTE["YouTube Embed Player<br/>(iframe / locked-down WebView)"]
    end

    PD -- "1. Sign in (Email/Google)" --> FBA
    PD -- "2. HTTPS + Firebase ID Token" --> API
    CA -- "HTTPS + Device JWT" --> API
    GHA -- "POST /api/sync + SYNC_SECRET" --> API

    API --> AUTH
    AUTH -- "verifyIdToken()" --> FBA
    API --> CACHE
    API -- "Read / Write" --> FS
    API -- "Metadata & Pagination" --> YTAPI
    CA -- "Video Playback" --> YTE
```

### 3.2 Design Patterns Applied

| Pattern | Location | Purpose |
|---|---|---|
| **Modular Router Pattern** | `backend/src/routes/*.js` | Each domain (`auth`, `children`, `channels`, `videos`, `settings`, `history`, `sync`) is isolated in its own Express Router. |
| **Chain of Responsibility** | `backend/src/middleware/authenticate.js` | Attempts Firebase ID token verification first; falls through to custom JWT verification if not a Firebase token. |
| **Factory Middleware Pattern** | `backend/src/middleware/validate.js` | `requireBody(...fields)` and `requireQuery(...params)` return composable Express validation middlewares. |
| **Repository / Centralized API Client** | `parent-dashboard/src/lib/api.ts` | Single `apiFetch` wrapper handling base URL, auth headers, `401` redirect, and JSON error extraction. |
| **Custom Hook Repository** | `child-app/hooks/useApi.ts` | Wraps `fetch` with `AsyncStorage` JWT lookup and memoizes the API object via `useMemo` to prevent unnecessary re-renders. |
| **Cache-Aside (TTL + Explicit Invalidation)** | `backend/src/routes/videos.js`, `channels.js` | In-memory `Map` caches sorted feeds for 60s and is explicitly invalidated on `hide`, `unhide`, channel add, and channel remove. |
| **Defense-in-Depth Sandboxing** | `child-app/components/SafeVideoPlayer.tsx` | Combines WebView multi-window disabling, `originWhitelist`, `onShouldStartLoadWithRequest`, injected JS link interception, touch blockers, and end-screen overlay. |
| **Optimistic UI with Undo** | `parent-dashboard/src/app/page.tsx` | Channel removal updates UI immediately and delays the `DELETE` call by 5 seconds to allow an undo action. |
| **Memoization & Virtualization** | `child-app/App.tsx` | `React.memo` on `VideoCard`/`UpNextCard`, `useMemo` on derived lists, and `FlatList` windowing props. |

---

## 4. Architectural Layers & Responsibilities

```mermaid
flowchart LR
    UI["Presentation Layer<br/>Next.js Pages & RN Views"]
    CLIENT["Client Data Layer<br/>api.ts & useApi.ts"]
    MW["API Gateway & Middleware<br/>CORS, JSON, Auth, Validate"]
    ROUTES["Domain Route Layer<br/>auth, children, channels, videos,<br/>settings, history, sync"]
    SVC["Integration Services<br/>firebase.js & youtube.js"]
    DB["Persistence Layer<br/>Cloud Firestore & AsyncStorage"]

    UI --> CLIENT --> MW --> ROUTES --> SVC --> DB
```

- **Presentation Layer**:
  - `parent-dashboard/src/app/`: Login, profile grid, per-child dashboard (limits, channel search/whitelisting, video hide/unhide, history), standalone `/history` page, and `/privacy` page.
  - `child-app/App.tsx` & `components/`: Device login, profile selector, sleep lock screen (with parent override), Home feed with Shorts shelf, vertical Shorts player, Watch screen with Up Next, Subscriptions, You/History, and `MathTollbooth`.
- **Client Data Layer**:
  - `parent-dashboard/src/lib/api.ts`: Reads `kidtube_token` from `localStorage`, attaches Bearer header, handles `401` logout/redirect.
  - `child-app/hooks/useApi.ts`: Reads `kidtube_token` from `AsyncStorage`, wraps typed endpoints, memoized with `useMemo`.
- **API Gateway & Middleware Layer**:
  - `backend/index.js`: Validates `JWT_SECRET` and `SYNC_SECRET` on boot, enforces CORS origin allowlist, parses JSON up to `1mb`, mounts `/health` and `/api/*` routers, and handles 404/500 errors.
  - `authenticate.js`: Dual-strategy bearer token authentication.
  - `validate.js`: Required body and query field enforcement.
- **Domain Route Layer**:
  - Business logic for parent/device auth, child profiles, channel indexing/search, paginated feed + on-demand YouTube backfill, global settings, watch history, and nightly sync.
- **Integration Services Layer**:
  - `backend/src/firebase.js`: Initializes Firebase Admin SDK via `FIREBASE_SERVICE_ACCOUNT` JSON env var or local `firebase-service-account.json`.
  - `backend/src/youtube.js`: Encapsulates YouTube Data API v3 calls (`resolveChannelId`, `searchChannels`, `fetchChannelVideosPage`, `fetchChannelVideos`, `filterAndGetVideos`).
- **Persistence Layer**:
  - Cloud Firestore (source of truth across devices), backend in-memory `feedCache` (`Map`), and client-side `AsyncStorage` (child auth token, cached video feed, daily screen-time counter) / `localStorage` (parent token & email).

---

## 5. Cross-Tier Communication & Integrations

| Source | Target | Protocol / Auth | Base URL / Configuration |
|---|---|---|---|
| Parent Dashboard | Firebase Auth | HTTPS (Firebase SDK) | `NEXT_PUBLIC_FIREBASE_*` env vars |
| Parent Dashboard (`api.ts`) | Backend API | HTTPS + `Authorization: Bearer <Firebase ID Token>` | `NEXT_PUBLIC_BACKEND_URL` or fallback `https://kidtube-almy.onrender.com` |
| Parent Dashboard (`history/page.tsx`) | Backend API | HTTPS + `Authorization: Bearer <Firebase ID Token>` | Hardcoded `https://kidtube-almy.onrender.com` |
| Child App (`useApi.ts` & `App.tsx`) | Backend API | HTTPS + `Authorization: Bearer <JWT>` | `EXPO_PUBLIC_BACKEND_URL` or fallback `https://kidtube-almy.onrender.com` |
| Child App (`SafeVideoPlayer.tsx`) | YouTube Embed | HTTPS iframe (Web) / `react-native-youtube-iframe` WebView (Android/iOS) | `https://www.youtube.com/embed/{videoId}` (web) or `https://lonelycpp.github.io/react-native-youtube-iframe/iframe_v2.html` (native) |
| Backend API | YouTube Data API v3 | HTTPS + API Key | `process.env.YOUTUBE_API_KEY` |
| Backend API | Cloud Firestore | Firebase Admin SDK (gRPC/HTTPS) | `FIREBASE_SERVICE_ACCOUNT` env var or `backend/firebase-service-account.json` |
| GitHub Actions | Backend `/api/sync` | HTTPS `POST` + `Authorization: Bearer <SYNC_SECRET>` | `secrets.BACKEND_URL` & `secrets.SYNC_SECRET` |

---

## 6. Major Components & Modules

### 6.1 Backend (`backend/`)
- **`index.js`**: Express app bootstrap, fail-fast checks for `JWT_SECRET` and `SYNC_SECRET`, CORS allowlist (`localhost:3000`, `exp://localhost:8081`, `http://localhost:8081`, any `exp://*`, any `*.vercel.app`, or custom `ALLOWED_ORIGINS`), `/health`, route mounting, 404 & error handlers.
- **`src/firebase.js`**: Initializes `firebase-admin` once and exports `{ admin, db }`.
- **`src/youtube.js`**:
  - `resolveChannelId(query)`: Resolves `@handle` via `search.list` (`maxResults: 1`) or verifies a direct channel ID via `channels.list`.
  - `searchChannels(query, maxResults = 6)`: Returns `{ channelId, title, description, thumbnail }[]` for direct name search in the Parent Dashboard.
  - `fetchChannelVideosPage(channelId, pageToken, maxResults = 50, knownPlaylistId)`: Fetches one page from the channel's `uploads` playlist and returns `{ videoIds, nextPageToken, uploadsPlaylistId }`.
  - `fetchChannelVideos(channelId, maxResults = 50)`: Walks `nextPageToken` pages until `maxResults` IDs are collected.
  - `filterAndGetVideos(videoIds, disableShorts, blockedCategoryIds, blockedKeywords)`: Chunks IDs into groups of 50 (YouTube's `videos.list` cap), parses ISO 8601 durations, computes `isShort` (`duration <= 61s` OR `#shorts`/`shorts`/`#short` tag OR `#shorts` in title/description), optionally skips Shorts/categories/keywords, and formats normalized video objects.
- **`src/middleware/authenticate.js`**: Verifies Firebase ID token (sets `req.user = { uid: decoded.email.toLowerCase(), email: decoded.email.toLowerCase() }`) or falls back to JWT verification.
- **`src/middleware/validate.js`**: `requireBody(...)` and `requireQuery(...)` factory validators returning HTTP `400` on missing fields.
- **`src/routes/auth.js`**: Parent device signup, login (issues 365-day JWT), and authenticated device-password update.
- **`src/routes/children.js`**: Create/list/delete child profiles (with batch deletion of `subscriptions` subcollection) and update `dailyLimitMins`/`bedtime`.
- **`src/routes/channels.js`**: Channel search, batch approval (comma-separated `@handles`, IDs, or names; indexes up to 100 videos when missing or `< 25` indexed), list, and delete. Invalidates child feed cache on add/delete.
- **`src/routes/videos.js`**: Paginated feed (`GET /api/videos`), 60s in-memory TTL cache, omits heavy `description` field from feed payloads, `/hide`, `/unhide`, `/stars`, and `POST /api/videos/load-more` (walks up to 2 YouTube playlist pages per unexhausted channel to permanently cache older videos).
- **`src/routes/settings.js`**: Global `disableShorts` (default `true`) and `educationalTollbooth` (default `false`) toggles.
- **`src/routes/history.js`**: Prepends watch events capped at `MAX_HISTORY_ENTRIES = 50` per child.
- **`src/routes/sync.js`**: `POST /api/sync` protected by `SYNC_SECRET`; checks the 5 newest videos per globally registered channel and stores unseen ones with `disableShorts = false` (so per-parent filtering happens at read time).

### 6.2 Parent Dashboard (`parent-dashboard/`)
- **`src/lib/api.ts`**: Centralized typed HTTP client with Bearer auth and `401` auto-redirect to `/login`.
- **`src/app/firebase.js`**: Singleton Firebase Web SDK initialization exporting `auth` and `googleProvider`.
- **`src/app/layout.tsx`**: Root layout loading `Inter` font and wrapping children in `GoogleOAuthProvider`.
- **`src/app/login/page.tsx`**: Email/password sign-in/sign-up and Google Sign-In popup via Firebase Auth; stores Firebase ID token (`kidtube_token`) and email (`kidtube_userId`) in `localStorage`.
- **`src/app/page.tsx`**:
  - Profile selector view (when no child is selected): create/delete child profiles, toggle global `disableShorts` and `educationalTollbooth`, and set the child-device login password.
  - Per-child dashboard (when a child is selected): edit `dailyLimitMins` (`0` = unlimited) and `bedtime` (`HH:MM`), live debounced (350ms) YouTube channel search with one-click `+ Allow` (`Added ✓` state), direct `@handle` batch submit, approved channel list with 5s undoable remove, per-channel video manager modal (`hide`/`unhide` individual videos), and watch history list.
- **`src/app/history/page.tsx`**: Dedicated watch history page with multi-child tab selector. *(Uses hardcoded Render URL instead of `api.ts`.)*
- **`src/app/privacy/page.tsx`**: Static COPPA privacy policy text and an unwired `"Delete All Data"` button.

### 6.3 Child App (`child-app/`)
- **`hooks/useApi.ts`**: Memoized typed API client reading `kidtube_token` from `AsyncStorage`. Supports `getSettings`, `getChildren`, `getVideos`, `getVideosPage`, `loadMoreFromYouTube`, `getHistory`, `logHistory`, `awardStars`, and `login`.
- **`App.tsx`**:
  - **Auth & Profile**: Device login screen (`POST /api/login`), dark-mode `"Who's Watching?"` profile selector.
  - **Screen-Time & Bedtime Lock**: Tracks `timeSpentToday` every 60 seconds in `AsyncStorage` (`timeSpent_${childId}_${YYYY-MM-DD}`). Locks app when `dailyLimitMins > 0 && timeSpentToday >= dailyLimitMins` or current `HH:MM >= bedtime`. Includes **Parent Override** modal verifying password via `POST /api/login`.
  - **YouTube-Style UI (No Child-Safety Giveaways)**: Uses `@expo/vector-icons`, clean `YouTube` header (logo resets cleanly to Home, inline search bar `"Search YouTube"`, profile initial avatar), `Subscribed` pills instead of green safety shields, and bottom nav (`Home`, `Shorts` [hidden when `disableShorts === true`], `Subscriptions`, `You`).
  - **Home Feed & Infinite Scroll**: Category/channel filter chips, horizontal 9:16 **Shorts shelf** (tapping jumps directly into Shorts player at that index), 16:9 video cards with duration badges and relative timestamps, dual scroll triggers (`onScroll` 600px proximity + `onEndReached`), auto-fill when page 1 has `< 10` regular videos, `"Load more videos"` footer button, and automatic fallback to `POST /api/videos/load-more` when Firestore runs out of cached videos.
  - **Watch View**: Persistent `YouTubeHeader` above pinned 16:9 `SafeVideoPlayer`, title, relative time, channel row with `Subscribed` pill, Like/Save pills, and **Up Next** list (capped at top 20).
  - **Shorts Tab**: Dark-mode full-viewport vertical `FlatList` measured via `onLayout`, 1:1 paging/snapping, `onViewableItemsChanged` auto-play, web mouse-wheel (450ms throttle) and `ArrowUp`/`ArrowDown` keyboard shortcuts, right-side action rail (`Like`, `Sound/Mute`, Up/Down chevron buttons), and auto-history logging.
  - **Subscriptions Tab**: Horizontal channel avatar bar filtering the video feed per channel with infinite scroll.
  - **You / Library Tab**: Profile banner, stars count, today's screen-time progress bar, bedtime note, and Watch History list.
  - **Fast Background Sync**: Silent poll every **15 seconds** (plus immediately on browser tab `visibilitychange`) to pick up newly added/removed channels and global setting toggles without flicker.
- **`components/SafeVideoPlayer.tsx`**:
  - **Web**: Direct YouTube `<iframe>` with `autoplay=1`, `playsinline=1`, `rel=0`, `modestbranding=1`, `iv_load_policy=3`, `fs=1`, `enablejsapi=1`, and `loop=1&playlist={videoId}` for Shorts. Uses `postMessage` JS API for mute/unmute and tap-to-pause/play.
  - **Native (Android/iOS)**: `react-native-youtube-iframe` with `forceAndroidAutoplay={true}`, `onReady`-triggered play, `allowsFullscreenVideo: true`, `setSupportMultipleWindows: false`, `onOpenWindow: () => {}`, restricted `originWhitelist`, strict `onShouldStartLoadWithRequest` (allows only `about:blank`, `data:`, `lonelycpp.github.io/react-native-youtube-iframe/`, and current `/embed/${videoId}`), injected JS blocking `window.open` and external `<a>` clicks, and end-screen replay overlay.
  - **Touch Blockers**: Surgical bottom-right blocker (`43% × 12.5%` web; `52% × 18%` native) covering **More videos / YouTube / Watch on YouTube**, plus top-left `70% × 52px` title blocker on native regular videos, keeping **Fullscreen**, **Scrubber**, **Play/Pause**, **Volume**, **CC**, and **Settings** clickable.
- **`components/MathTollbooth.tsx`**: Full-screen modal triggered every 3 videos when `educationalTollbooth` is enabled. Generates random addition/subtraction problems with custom numeric keypad; switches to easier addition (`1–5`) after 3 failed attempts; awards `+10` stars on completion.

---

## 7. End-to-End Execution Flows & Sequence Diagrams

### 7.1 Parent Channel Search & Approval Flow

```mermaid
sequenceDiagram
    actor Parent
    participant PD as Parent Dashboard
    participant API as Backend API
    participant YT as YouTube Data API v3
    participant FS as Firestore
    participant CACHE as Feed Cache

    Parent->>PD: Types "Blippi" in Add Channels input
    Note over PD: Debounced 350ms
    PD->>API: GET /api/channels/search?q=Blippi (Firebase ID Token)
    API->>YT: search.list(type=channel, maxResults=6)
    YT-->>API: Matching channels
    API-->>PD: [{channelId, title, description, thumbnail}]
    Parent->>PD: Clicks "+ Allow"
    PD->>API: POST /api/channels {query: channelId, childId}
    API->>FS: Check channels/{id} & videos count (< 25?)
    opt Needs indexing or backfill
        API->>YT: fetchChannelVideos(channelId, 100)
        API->>YT: videos.list (chunks of 50)
        API->>FS: Batch upsert channels/{id} & videos/{videoId}
    end
    API->>FS: Set users/{uid}/children/{childId}/subscriptions/{channelId}
    API->>CACHE: invalidateChildFeedCache(uid, childId)
    API-->>PD: 200 {message, addedChannels, videosProcessed, videosApproved}
    PD->>API: GET /api/channels?childId={childId}
```

### 7.2 Child App Login, Feed Loading & Infinite Scroll Flow

```mermaid
sequenceDiagram
    actor Child
    participant CA as Child App
    participant AS as AsyncStorage
    participant API as Backend API
    participant FS as Firestore
    participant YT as YouTube Data API v3

    Child->>CA: Parent enters email & device password
    CA->>API: POST /api/login {email, password}
    API->>FS: Read accounts/{email}
    API-->>CA: 200 {token (JWT), userId}
    CA->>AS: Save kidtube_token
    CA->>API: GET /api/settings + GET /api/children
    Child->>CA: Selects profile
    CA->>AS: Load cached feed (instant UI)
    CA->>API: GET /api/videos?childId=X&offset=0&limit=20 + GET /api/history
    API-->>CA: {videos[20], hasMore, total}
    Child->>CA: Scrolls near bottom
    alt More cached videos in Firestore
        CA->>API: GET /api/videos?childId=X&offset=20&limit=20
        API-->>CA: Next 20 videos (sorted newest-first)
    else Firestore cache exhausted
        CA->>API: POST /api/videos/load-more {childId: X}
        API->>YT: fetchChannelVideosPage(nextPageToken, 50)
        API->>FS: Batch save new older videos & update nextPageToken
        API-->>CA: {added, hasMoreOlder}
        CA->>API: GET /api/videos?childId=X&offset=N&limit=20
        API-->>CA: Newly fetched older videos
    end
```

### 7.3 Nightly Sync Job

```mermaid
sequenceDiagram
    participant GHA as GitHub Actions (02:00 UTC)
    participant API as POST /api/sync
    participant FS as Firestore
    participant YT as YouTube Data API v3

    GHA->>API: POST /api/sync (Bearer SYNC_SECRET)
    API->>API: Verify SYNC_SECRET
    API->>FS: List all docs in channels/
    loop Each channel
        API->>YT: fetchChannelVideos(channelId, 5)
        API->>FS: Check which videoIds are missing in videos/
        opt New videos found
            API->>YT: filterAndGetVideos(newIds, disableShorts=false)
            API->>FS: Batch upsert videos/{videoId}
        end
    end
    API-->>GHA: 200 {channelsChecked, newVideosProcessed, newVideosAdded}
```

---

## 8. Implementation Decisions & Key Configurations

- **Why `disableShorts = false` during channel indexing & nightly sync**: The `videos/` collection is shared globally across all parent accounts. Dropping Shorts at ingestion time would break Shorts for parents who have `disableShorts: false`. Instead, each video is tagged with `isShort`, and filtering happens on the client per parent setting.
- **Why `feedCache` is in-memory instead of Redis**: Keeps hosting zero-cost on Render free tier while eliminating repeated Firestore reads; invalidated explicitly on `hide`, `unhide`, channel add, and channel remove.
- **Why `videos.list` is chunked by 50**: YouTube Data API v3 enforces a hard limit of 50 video IDs per `videos.list` call.
- **Why `SafeVideoPlayer` splits Web vs Native**: On Web, `react-native-web-webview` frequently dropped post-ready `playVideo` commands, so a direct YouTube `<iframe>` with `autoplay=1` gives instant playback and native browser fullscreen. On Android/iOS, `react-native-youtube-iframe` exposes `webViewProps` needed to intercept redirects and block popups.
- **Why `eas.json` sets `"buildType": "apk"` on `production`**: Allows direct sideloading of a signed `.apk` without Play Store `.aab` conversion or Expo Go. `"channel": "production"` enables instant OTA JS updates via `eas update`.
- **Why `child-app/app.json` uses `runtimeVersion.policy: "appVersion"`**: Ensures OTA updates only target compatible native binaries (`1.0.0`).
- **Environment Variable Names** *(values omitted)*:
  - `backend/.env`: `PORT`, `JWT_SECRET`, `SYNC_SECRET` *(plus optional/production: `YOUTUBE_API_KEY`, `FIREBASE_SERVICE_ACCOUNT`, `ALLOWED_ORIGINS`)*
  - `parent-dashboard/.env.local`: `NEXT_PUBLIC_GOOGLE_CLIENT_ID`, `NEXT_PUBLIC_FIREBASE_API_KEY`, `NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN`, `NEXT_PUBLIC_FIREBASE_PROJECT_ID`, `NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET`, `NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID`, `NEXT_PUBLIC_FIREBASE_APP_ID`, `NEXT_PUBLIC_FIREBASE_MEASUREMENT_ID` *(plus optional: `NEXT_PUBLIC_BACKEND_URL`)*
  - `child-app` (optional): `EXPO_PUBLIC_BACKEND_URL` (defaults to `https://kidtube-almy.onrender.com`)

---

## 9. Complete API Reference

All endpoints except `/health`, `/api/signup`, `/api/login`, and `/api/sync` require:
```http
Authorization: Bearer <Firebase ID Token | Child Device JWT>
```

| Method | Path | Auth | Body / Query | Response |
|---|---|---|---|---|
| `GET` | `/health` | None | — | `{ status: "ok", service: "KidTube API", timestamp }` |
| `POST` | `/api/signup` | None | Body: `{ email, password }` | `201 { token, userId }` / `409` if exists |
| `POST` | `/api/login` | None | Body: `{ email, password }` | `200 { token, userId }` / `401` invalid |
| `POST` | `/api/device-password` | Bearer | Body: `{ password }` | `200 { message }` |
| `GET` | `/api/children` | Bearer | — | `200 Child[]` (ordered by `createdAt` asc) |
| `POST` | `/api/children` | Bearer | Body: `{ name, avatar? }` | `201 Child` |
| `POST` | `/api/children/:childId/settings` | Bearer | Body: `{ dailyLimitMins?, bedtime? }` | `200 { success, updated }` |
| `DELETE` | `/api/children/:childId` | Bearer | — | `200 { success, message }` (deletes `subscriptions` subcollection too) |
| `GET` | `/api/channels/search` | Bearer | Query: `q` | `200 { channelId, title, description, thumbnail }[]` (empty if `q.length < 2`) |
| `GET` | `/api/channels` | Bearer | Query: `childId` | `200 Subscription[]` (ordered by `addedAt` desc) |
| `POST` | `/api/channels` | Bearer | Body: `{ query, childId }` (comma-separated allowed) | `200 { message, addedChannels, videosProcessed, videosApproved, errors? }` |
| `DELETE` | `/api/channels/:id` | Bearer | Query: `childId` | `200 { message }` |
| `GET` | `/api/videos` | Bearer | Query: `childId`, `includeHidden?`, `channelId?`, `offset?`, `limit?` | `200 Video[]` (unpaginated) or `200 { videos, hasMore, total }` (when `offset`/`limit` provided) |
| `POST` | `/api/videos/load-more` | Bearer | Body: `{ childId }` | `200 { added, hasMoreOlder }` |
| `POST` | `/api/videos/hide` | Bearer | Body: `{ childId, videoId }` | `200 { success: true }` |
| `POST` | `/api/videos/unhide` | Bearer | Body: `{ childId, videoId }` | `200 { success: true }` |
| `POST` | `/api/videos/stars` | Bearer | Body: `{ childId, starsToAdd? }` (default `10`) | `200 { success: true, starsAdded }` |
| `GET` | `/api/settings` | Bearer | — | `200 { disableShorts, educationalTollbooth }` |
| `POST` | `/api/settings` | Bearer | Body: `{ disableShorts?, educationalTollbooth? }` | `200 { message, settings }` |
| `GET` | `/api/history` | Bearer | Query: `childId` | `200 HistoryEntry[]` (max 50, newest first) |
| `POST` | `/api/history` | Bearer | Body: `{ childId, videoId, title?, channelTitle?, thumbnail? }` | `200 { success: true }` |
| `POST` | `/api/sync` | `SYNC_SECRET` | — | `200 { message, channelsChecked, newVideosProcessed, newVideosAdded, errors? }` |

---

## 10. Database Schema (Cloud Firestore)

```mermaid
erDiagram
    ACCOUNTS {
        string email PK "lowercased parent email"
        string passwordHash "scrypt$N$r$p$salt$key"
        number tokenVersion "revocation counter"
        string passwordUpdatedAt "ISO-8601"
        string passwordMigratedAt "optional ISO-8601"
    }
    USERS_SETTINGS {
        string uid PK "users/{email}/settings/global"
        boolean disableShorts
        boolean educationalTollbooth
    }
    CHILDREN {
        string id PK "users/{uid}/children/{childId}"
        string name
        string avatar
        number stars
        number dailyLimitMins "0 = unlimited"
        string bedtime "HH:MM or empty"
        string[] hiddenVideos
        object[] history "capped at 50 entries"
        string createdAt "ISO-8601"
    }
    SUBSCRIPTIONS {
        string channelId PK "children/{childId}/subscriptions/{channelId}"
        string channelTitle
        string addedAt "ISO-8601"
    }
    CHANNELS {
        string channelId PK
        string channelTitle
        string addedAt "ISO-8601"
        string uploadsPlaylistId "cursor metadata"
        string nextPageToken "nullable"
        boolean exhausted
    }
    VIDEOS {
        string videoId PK
        string title
        string description "omitted from feed API"
        object thumbnails "default/medium/high/maxres"
        string channelId FK
        string channelTitle
        string categoryId
        number duration "seconds"
        boolean isShort
        string publishedAt "ISO-8601"
    }

    ACCOUNTS ||--o| USERS_SETTINGS : owns
    ACCOUNTS ||--o{ CHILDREN : manages
    CHILDREN ||--o{ SUBSCRIPTIONS : subscribes_to
    CHANNELS ||--o{ SUBSCRIPTIONS : referenced_by
    CHANNELS ||--o{ VIDEOS : contains
```

### Local Client Storage Keys
- **Parent Dashboard (`localStorage`)**: `kidtube_token`, `kidtube_userId`
- **Child App (`AsyncStorage`)**: `kidtube_token`, `kidtube_cached_videos_${childId}`, `timeSpent_${childId}_${YYYY-MM-DD}`

---

## 11. Repository Folder Structure

```text
kidver/
├── .github/
│   └── workflows/
│       └── nightly-sync.yml          # Daily 02:00 UTC sync cron
├── README.md                         # Project overview
├── TECHNICAL_DOCUMENTATION.md        # This file
├── backend/
│   ├── index.js                      # Express entry point & CORS
│   ├── package.json
│   ├── tunnel.js                     # Optional localtunnel helper
│   ├── .env                          # Local env vars (gitignored)
│   ├── firebase-service-account.json # Local Firebase Admin key (gitignored)
│   └── src/
│       ├── firebase.js               # Firebase Admin init ({ admin, db })
│       ├── youtube.js                # YouTube Data API v3 helpers
│       ├── middleware/
│       │   ├── authenticate.js       # Firebase token -> JWT chain
│       │   └── validate.js           # requireBody / requireQuery factories
│       └── routes/
│           ├── auth.js
│           ├── channels.js
│           ├── children.js
│           ├── history.js
│           ├── settings.js
│           ├── sync.js
│           └── videos.js
├── parent-dashboard/
│   ├── next.config.mjs
│   ├── tailwind.config.ts
│   ├── package.json
│   ├── .env / .env.local             # Local env vars (gitignored)
│   └── src/
│       ├── lib/
│       │   └── api.ts                # Centralized HTTP client
│       └── app/
│           ├── firebase.js           # Firebase client SDK
│           ├── layout.tsx            # Root layout + GoogleOAuthProvider
│           ├── globals.css
│           ├── page.tsx              # Profiles, settings, channel search, manager
│           ├── login/page.tsx        # Email/Password & Google Sign-In
│           ├── history/page.tsx      # Standalone watch history view
│           └── privacy/page.tsx      # COPPA policy text (static delete button)
└── child-app/
    ├── app.json                      # Expo config (package, EAS projectId, updates)
    ├── eas.json                      # EAS profiles (production builds APK)
    ├── index.ts                      # registerRootComponent(App)
    ├── tsconfig.json                 # strict: true
    ├── package.json
    ├── App.tsx                       # Full child app UI & state
    ├── hooks/
    │   └── useApi.ts                 # Memoized child API hook
    └── components/
        ├── SafeVideoPlayer.tsx       # Web iframe / locked-down native WebView
        └── MathTollbooth.tsx         # Addition/subtraction gamification gate
```

---

## 12. Feature Implementation Status Matrix

| Feature | Status | Notes |
|---|---|---|
| Parent Email/Password & Google Auth | **Fully Implemented** | Uses Firebase Auth in `parent-dashboard/src/app/login/page.tsx`. |
| Child Device Login & JWT Isolation | **Fully Implemented** | `POST /api/login` issues 365-day JWTs. |
| Multi-Child Profiles (Create/List/Delete) | **Fully Implemented** | Delete cascades to `subscriptions` subcollection. |
| Direct YouTube Channel Search (`+ Allow`) | **Fully Implemented** | Debounced 350ms search via `GET /api/channels/search`. |
| Batch Channel Whitelisting (`@handle` / ID) | **Fully Implemented** | Comma-separated, indexes up to 100 videos per channel. |
| Video-Level Hide / Unhide | **Fully Implemented** | Stored in `hiddenVideos[]` per child; invalidates feed cache. |
| Screen-Time Daily Limit & Bedtime Lock | **Fully Implemented** | Enforced client-side via `AsyncStorage` minute counter. |
| Parent Override Unlock on Lock Screen | **Fully Implemented** | Re-verifies password against `POST /api/login`. |
| Watch History Logging & Viewing | **Fully Implemented** | Capped at 50 entries per child. |
| Global `disableShorts` & `educationalTollbooth` | **Fully Implemented** | Synced every 15s and on tab focus in Child App. |
| Educational Math Tollbooth & Stars | **Fully Implemented** | Triggers every 3 videos when enabled; awards `+10` stars. |
| YouTube-Style Child UI & Watch View | **Fully Implemented** | Vector icons, header logo -> Home, inline search, Up Next, Subscriptions, You tab. |
| Shorts Shelf & Vertical Auto-Playing Shorts | **Fully Implemented** | `onLayout` 1:1 paging, `onViewableItemsChanged`, web wheel/arrow keys, loop, mute toggle. |
| Infinite Scroll + On-Demand YouTube Backfill | **Fully Implemented** | Paginated `GET /api/videos` + `POST /api/videos/load-more` + `onScroll` fallback. |
| Fullscreen Playback (Web & Native) | **Fully Implemented** | `fs=1` / `allowFullScreen` (web) and `preventFullScreen: false` + `allowsFullscreenVideo: true` (native). |
| Android Redirect & "Watch on YouTube" Blocking | **Fully Implemented** | `setSupportMultipleWindows: false`, `onShouldStartLoadWithRequest`, `originWhitelist`, injected JS, touch blockers (pushed in `362cca7`, OTA `bf0c1bf6-...`, fresh APK `a18c22b8-...`). |
| Nightly Sync Cron Job | **Fully Implemented** | GitHub Actions workflow calling `POST /api/sync` daily at `02:00 UTC`. |
| Standalone Android APK & OTA Updates | **Fully Implemented** | Signed APK via EAS `production` profile; OTA updates via `expo-updates`. |
| Offline Video Feed Cache | **Partially Implemented** | Caches fetched video list metadata in `AsyncStorage` (does not cache video streams). |
| AI Thumbnail Moderation (`nsfwjs` / TFJS) | **Not Implemented (Docs/Deps Only)** | Described in `README.md` and installed in `backend/package.json`, but **never imported or called**. |
| Data Deletion Button on `/privacy` | **Not Implemented (UI Stub Only)** | `<button>Delete All Data</button>` has no `onClick` handler or backend endpoint. |
| Password Hashing for Device Passwords | **Not Implemented** | Stored and compared in plaintext in `accounts/{email}`. |
| Automated Tests (Unit / Integration / E2E) | **Not Implemented** | `backend/package.json` `test` script exits with error; no test suite exists. |

---

## 13. Security, Authentication, Authorization & Error Handling

### 13.1 Authentication & Authorization (RBAC)
- **Parent Dashboard:** Firebase Authentication issues short-lived ID tokens verified server-side via `admin.auth().verifyIdToken(token, true)` (`checkRevoked: true`). Always assigned `role: 'parent'`, `authSource: 'firebase'`.
- **Child Devices:** Never receive parent Firebase credentials; they authenticate via `POST /api/login` to receive a custom 365-day JWT signed with `JWT_SECRET` carrying `{ uid, email, role: 'child', childId, tokenVersion, jti }`. Custom JWTs **never** receive parent permissions even if a forged token claims `role: 'parent'`.
- **Optional `childId` Binding:**
  - When `childId` is omitted on `POST /api/login`, an **unbound** child token (`childId: null`) is issued to preserve `"Who's Watching?"` and Parent Override password verification.
  - When `childId` is provided, the backend verifies ownership under `users/{email}/children/{childId}` before issuing a **bound** child token restricted strictly to that child.
- **Reusable Authorization Middleware (`backend/src/middleware/authorize.js`):**
  - `requireRole(...roles)`, `requireParent`, `requireParentOrChild` enforce role boundaries (`401`/`403`).
  - `requireChildAccess(source)` enforces `childId` binding (`403` on mismatch) and verifies Firestore document existence under `users/{req.user.uid}/children/{childId}` (`404` otherwise, preventing cross-parent IDOR and orphan documents).
- **Token Revocation:** Updating the device password (`POST /api/device-password`, parent-only) increments `accounts/{email}.tokenVersion`, immediately revoking all older child JWTs (including legacy tokens).
- **Nightly Sync:** Guarded separately by `Authorization: Bearer ${SYNC_SECRET}`.
- **Data Isolation:** All Firestore user paths are scoped under `users/{req.user.uid}/children/{childId}`, and `GET /api/videos?channelId=...` verifies the child is subscribed to the requested channel (`403` otherwise).

### 13.1.2 Secure Device Password Hashing (`backend/src/utils/password.js`)
- **Algorithm:** Node.js built-in memory-hard **`crypto.scrypt`** (zero native addon dependencies).
- **Default Parameters:** `N = 32768`, `r = 8`, `p = 1`, `keyLen = 64`, `salt = 16 random bytes` (~32 MB RAM, ~128 ms local benchmark). Chosen as a safe balance for 512 MB Render free-tier containers; configurable via `SCRYPT_N` (e.g., `65536` or `131072` after host benchmarking).
- **Local Benchmark (`crypto.scryptSync`):** `N=16384` (~16 MB, 65 ms) • `N=32768` (~32 MB, 128 ms) • `N=65536` (~64 MB, 255 ms) • `N=131072` (~128 MB, 511 ms).
- **Storage Format:** `scrypt$<N>$<r>$<p>$<saltBase64>$<derivedKeyBase64>`.
- **Strict Parsing & DoS Protection:** `parseStoredHash` validates exact segment count, power-of-2 `N` in `[16384, 131072]`, `r` in `[1, 16]`, `p` in `[1, 4]`, canonical base64 salt (`16–64` bytes) and key (`32–128` bytes), and a hard `256 MB` memory ceiling. Verification uses `crypto.timingSafeEqual`.
- **Concurrency Limit:** Max `2` simultaneous scrypt operations (`MAX_SCRYPT_QUEUE = 20`); overloaded requests fail cleanly with `503`.
- **Account Schema (`accounts/{email}`):** `{ email, passwordHash, passwordUpdatedAt, passwordMigratedAt?, tokenVersion }`. Legacy plaintext `password` is deleted via `FieldValue.delete()` on migration or password update.

### 13.1.3 Legacy Plaintext Password Migration Strategy
- `POST /api/login` checks `passwordHash` first and **never** falls back to plaintext once a hash exists.
- For legacy accounts containing only `password`: verifies with constant-time comparison first (returns `401` with zero DB mutation or hashing on failure).
- On success, **precomputes `replacementHash` once before `db.runTransaction`**, then inside the transaction re-reads `accounts/{email}` fresh:
  - If a concurrent login already migrated it, verifies against the newly stored `passwordHash` instead.
  - Otherwise, verifies legacy plaintext is unchanged, writes `passwordHash` + `passwordMigratedAt` + `passwordUpdatedAt`, and deletes `password` atomically.
- Never issues a JWT before verification and migration commit. Both child login and Parent Override share this flow.

### 13.1.4 Secret Management & Rotation (`backend/src/config/secrets.js`)
- All hardcoded `JWT_SECRET` and `SYNC_SECRET` fallbacks are removed.
- `validateSecrets()` runs on server startup in `backend/index.js` and rejects missing, placeholder, or (`NODE_ENV === 'production'`) `< 32`-character secrets without ever printing secret values.
- **Generating Secure Secrets:**
  ```bash
  node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"
  ```
- **Nightly Sync (`POST /api/sync`):** Strictly requires `Authorization: Bearer <SYNC_SECRET>` compared with `crypto.timingSafeEqual`. Matches `.github/workflows/nightly-sync.yml`.
- **Rotation Impact & Procedure:**
  - **Per-account child revocation:** Use `POST /api/device-password` (increments `tokenVersion`; leaves other families untouched).
  - **`JWT_SECRET` rotation:** Immediately invalidates **every** issued child JWT globally; treat as a planned rollout before updating Render.
  - **`SYNC_SECRET` rotation:** Update `SYNC_SECRET` on Render and in GitHub repository secrets together so the `02:00 UTC` cron stays uninterrupted.
  - **Pre-deploy check:** Verify existing Render `JWT_SECRET` and `SYNC_SECRET` are each ≥ 32 characters and non-placeholder before deploying Feature 2.

### 13.1.5 Login Abuse Protection (`backend/src/middleware/rateLimit.js`)
- `backend/index.js` sets `app.set('trust proxy', 1)` for Render's reverse proxy so `req.ip` reflects the real client IP (never trusting raw `X-Forwarded-For`).
- Sliding 15-minute window on `POST /api/login` and `POST /api/signup`: max **30 requests/IP** and max **10 failed attempts/`ip:normalizedEmail`**.
- Successful login clears the `ip:email` failure counter (prevents locking out families sharing a device/Wi-Fi).
- Returns `429` with `Retry-After` and generic messages (no account enumeration). Cleanup interval uses `.unref()`.
- *Limitation:* In-memory per process (resets on restart; not distributed across multiple instances).

### 13.1.1 Legacy Child JWT Migration & Expiration Strategy
1. **Current Transition Window (Active):** Existing custom child JWTs without a `role` claim are accepted *only* after passing `jwt.verify()` through the custom child-JWT path (never the Firebase path), downgraded strictly to `role: 'child'`, `childId: null`, `isLegacy: true`. They remain valid only while `accounts/{email}.tokenVersion === 0`.
2. **Immediate Parent-Triggered Revocation:** Any parent calling `POST /api/device-password` increments `tokenVersion`, immediately invalidating all legacy and pre-rotation tokens (`401`). Devices re-login and automatically receive modern versioned tokens.
3. **Planned Hard Cutoff (Future Release):** After existing deployed clients rotate or expire naturally (max 365 days from issuance), add a `LEGACY_JWT_CUTOFF` environment date to reject `isLegacy === true` tokens with `401`, and shorten new child-token TTL (e.g., 30–90 days with refresh).

### 13.2 Input Validation, Data Integrity & CORS (Feature 3)
- `backend/index.js` fails fast at startup via `validateSecrets()`, caps JSON bodies at `1mb`, returns structured `400` responses for malformed JSON (`SyntaxError`), `413` for oversized bodies, and `403` for disallowed CORS origins.
- CORS restricts origins to `ALLOWED_ORIGINS` (or default localhost/Expo origins), `exp://*`, and `*.vercel.app`.
- **Reusable Strict Validation (`backend/src/middleware/validate.js`):**
  - `validateBody(schema)`, `validateQuery(schema)`, `validateParams(schema)` reject unknown/protected fields (`role`, `uid`, `stars`, `tokenVersion`, `passwordHash`, `hiddenVideos`) by default and guard against non-object/array payloads.
  - Primitive rules eliminate unsafe JS coercion (`Boolean("false")`, `Number("60")`, `parseInt("abc")`): `strictString`, `strictEmail`, `strictBoolean`, `strictInt`, `strictQueryInt`, `strictId` (`/^[A-Za-z0-9_-]{1,64}$/`), `strictEnum`, `strictTimeHHMM` (`""` or `00:00–23:59`), and `strictHttpUrl` (`http(s)://` only, rejecting `javascript:`).
  - Consistent error format (backwards-compatible with clients reading `data.error`):
    ```json
    {
      "error": "Validation failed.",
      "details": [{ "field": "dailyLimitMins", "message": "dailyLimitMins must be between 0 and 1440." }]
    }
    ```
- **Endpoint-Specific Hardening:**
  - `auth.js`: valid email (≤ 254 chars); `password` max `128` chars enforced *before* scrypt; min `6` chars on `/signup` and `/device-password` (kept `min: 1` on `/login` for legacy compatibility).
  - `children.js`: `name` (1–80 chars), `avatar` (safe `http(s)` URL ≤ 500), `dailyLimitMins` (strict integer `0–1440`), `bedtime` (`""` or `HH:MM`).
  - `channels.js`: `query` (1–500 chars, max **10** channels per batch), `q` (1–100 chars), strict `:id` & `childId`.
  - `videos.js`: strict `offset` (`0–10000`), `limit` (`1–100`), `includeHidden` (`'true'|'false'`), `videoId`/`channelId`, and strict integer `starsToAdd` (`1–50`).
  - `settings.js`: strict booleans for `disableShorts` and `educationalTollbooth`; at least one valid field required.
  - `history.js`: strict `http(s)` `thumbnail` URL, length caps, and **atomic `db.runTransaction`** for concurrent watch-history writes with deduplication and 50-entry retention.
  - `authorize.js`: validates `childId` via `isValidId` (`400`) prior to Firestore lookup (`404`).
- **Automated Test Results (`cd backend && npm test`):** **26/26 passed, 0 failed** across 3 suites (`rbac.test.js`: 9, `security.test.js`: 9, `validation.test.js`: 8).

### 13.3 Error Handling
- **Backend:** Route-level `try/catch` blocks log context-prefixed errors (e.g., `[videos/load-more] error:`) and return clean JSON error messages without leaking stack traces; global Express error middleware catches unhandled errors (`500`).
- **Parent Dashboard:** `apiFetch` handles `401` by clearing `localStorage` and redirecting to `/login`; throws parsed `data.error` for UI toast feedback.
- **Child App:** `useApi` logs network/HTTP errors and returns `null` rather than crashing; falls back to cached `AsyncStorage` feed when offline.

---

## 14. Setup, Configuration, Running, Testing & Deployment

### 14.1 Prerequisites
- Node.js ≥ 18 and `npm`
- Firebase project (Firestore + Authentication enabled)
- Google Cloud YouTube Data API v3 key
- Expo account (for EAS builds / OTA updates)

### 14.2 Local Setup & Running

**1. Backend API (`http://localhost:8080`)**
```bash
cd backend
npm install
# Create backend/.env with PORT, JWT_SECRET, SYNC_SECRET, YOUTUBE_API_KEY
# Place firebase-service-account.json in backend/ (or set FIREBASE_SERVICE_ACCOUNT)
npm start
# Verify: GET http://localhost:8080/health
```

**2. Parent Dashboard (`http://localhost:3000`)**
```bash
cd parent-dashboard
npm install
# Create parent-dashboard/.env.local with NEXT_PUBLIC_FIREBASE_* and NEXT_PUBLIC_BACKEND_URL
npm run dev
```

**3. Child App (`http://localhost:8081` or Expo Go)**
```bash
cd child-app
npm install
# Optional: set EXPO_PUBLIC_BACKEND_URL=http://localhost:8080 to target local backend
npx expo start --web   # or npx expo start for mobile
```

### 14.3 Testing Foundation & CI (Feature 4)
- **Framework:** Node.js v24 built-in `node:test`, `node:assert/strict`, `--experimental-test-coverage`, and native TypeScript type-stripping (zero new npm dependencies).
- **Test Directory Structure:**
  - `backend/tests/helpers/mockEnv.js` — Shared in-memory Firestore mock (serialized transactions, `where`/`orderBy`/`limit`, `batch`, `FieldValue`), Firebase Admin auth mock, YouTube API mock, and HTTP request helper.
  - `backend/tests/unit/` — `password.test.js`, `validate.test.js`.
  - `backend/tests/integration/` — `routes.test.js` (channels, pagination, hide/unhide, cache invalidation, history dedupe/50-cap, cascade delete, nightly sync).
  - `backend/tests/contract/` — `api-contract.test.js` (verifies `api.ts` & `useApi.ts` payloads and `400`/`401`/`403`/`404`/`413` responses against real Express routes).
  - `backend/tests/` — `rbac.test.js` (Feature 1), `security.test.js` (Feature 2), `validation.test.js` (Feature 3).
  - `parent-dashboard/tests/api-client.test.ts` — Imports and tests the real `src/lib/api.ts` with mocked `fetch`, `localStorage`, and `window.location`.
  - `child-app/tests/video-helpers.test.ts` — Imports and tests the real `utils/videoHelpers.ts` (extracted from `App.tsx` and `SafeVideoPlayer.tsx` so production code and tests share the same implementation).
- **Cross-Platform Commands:**
  - Backend: `npm test`, `npm run test:unit`, `npm run test:integration`, `npm run test:contract`, `npm run test:coverage`
  - Parent Dashboard: `npx tsc --noEmit && npm test`
  - Child App: `npx tsc --noEmit && npm test`
- **Actual Executed Results (2026-12-24):**
  - `backend/`: **44/44 passed** (7 suites) — **87.88% lines**, **77.82% branches**, **93.13% functions** (`secrets.js`: 95.35%, `password.js`: 95.32%, `authenticate.js`: 91.41%, `children.js`: 91.30%, `settings.js`: 90.63%, `sync.js`: 89.77%, `history.js`: 88.51%, `auth.js`: 88.48%, `channels.js`: 88.32%, `rateLimit.js`: 84.00%, `validate.js`: 83.22%, `authorize.js`: 82.11%, `videos.js`: 79.86%).
  - `parent-dashboard/`: `tsc --noEmit` exit `0`, **4/4 passed**.
  - `child-app/`: `tsc --noEmit` exit `0`, **5/5 passed**.
  - **Total: 53/53 passed, 0 failed, 0 skipped.**
- **CI Workflow (`.github/workflows/ci.yml`):** Runs on PRs and pushes to `main` across 3 jobs (`backend`, `parent-dashboard`, `child-app`) using Node 24, `npm ci`, npm caching, and non-production dummy env vars. Leaves `.github/workflows/nightly-sync.yml` completely untouched.
- **Current Testing Gaps:** React DOM/component rendering tests (Next.js pages, `MathTollbooth`, `App.tsx` RN screens), `useApi.ts` direct import under Node (requires Expo/RN `AsyncStorage` mocking), live Firestore emulator tests, and device-level E2E tests (Playwright/Detox) remain future work.

### 14.3.1 Additional Verification Commands
- `cd backend && node -c index.js && node -c src/youtube.js && node -c src/routes/videos.js && node -c src/routes/channels.js`
- `cd parent-dashboard && npx tsc --noEmit && npm run lint`
- `cd child-app && npx tsc --noEmit`

### 14.4 Deployment
- **Backend → Render:** Auto-deploys from `main`. Build: `npm install`, Start: `npm start`. Set `JWT_SECRET`, `SYNC_SECRET`, `YOUTUBE_API_KEY`, `FIREBASE_SERVICE_ACCOUNT`, and optional `ALLOWED_ORIGINS`.
- **Parent Dashboard → Vercel:** Root directory `parent-dashboard`. Set all `NEXT_PUBLIC_FIREBASE_*` vars (and `NEXT_PUBLIC_BACKEND_URL`), then **Redeploy** after any env var change.
- **Child App APK → EAS Build:**
  ```bash
  cd child-app
  npx eas-cli build -p android --profile production
  ```
  *Note: Expo deletes hosted download links after 30 days, but downloaded/installed `.apk` binaries never expire.*
- **Child App OTA JS Updates → EAS Update:**
  ```bash
  cd child-app
  npx eas-cli update --branch production --environment production --message "Describe change"
  ```
- **Nightly Sync → GitHub Actions:** Set repository secrets `BACKEND_URL` and `SYNC_SECRET`.

---

### 16. Features 5–13 Implementation Summary (Phases 2, 3 & 4)
- **Feature 5 — Server-Authoritative Screen-Time Management** (`backend/src/routes/usage.js`):
  - `GET /api/usage?childId=...&tzOffsetMins=...`, `POST /api/usage/session/start` (returns `403` when locked by daily limit or bedtime), `POST /api/usage/session/heartbeat` (atomic transaction, max `300s` per heartbeat).
  - Stored in `users/{uid}/children/{childId}/usage/{YYYY-MM-DD}`.
- **Feature 6 — Cursor Pagination & Bounded Cache** (`backend/src/routes/videos.js`):
  - Stable composite `(publishedAt, videoId)` base64url cursor (`?cursor=...&limit=...` → `{ videos, hasMore, nextCursor, total }`) alongside backwards-compatible `offset`/`limit`.
  - Bounded in-memory LRU/TTL cache (`MAX_FEED_CACHE_ENTRIES = 100`, `60s` TTL).
- **Feature 7 — Resilient Background Sync Jobs** (`backend/src/services/syncJob.js`, `backend/src/routes/sync.js`):
  - Per-channel lock (`activeChannelLocks`), exponential backoff retries (`withRetry`), automatic moderation + educational classification, and persistent job tracking in `syncJobs/{jobId}`.
- **Feature 8 — Scalable Subcollections** (`history.js`, `videos.js`):
  - Dual-writes `children/{childId}/history/{videoId}` and `children/{childId}/hiddenVideos/{videoId}` subcollections while maintaining legacy arrays for backwards compatibility.
- **Feature 9 — Explainable Video Moderation Pipeline** (`backend/src/services/moderation.js`):
  - Advisory-only metadata risk scoring (`kidtube-metadata-safety-v1`) outputting `status` (`safe_candidate` | `needs_review` | `high_risk`), `riskScore`, `confidence`, `categories`, `reasons`, and `recommendation`. Integrated into channel indexing and nightly sync. Never auto-approves unapproved channels.
- **Feature 10 — Complete Account & Child-Data Deletion** (`backend/src/routes/account.js`, `parent-dashboard/src/app/privacy/page.tsx`):
  - `DELETE /api/account` (parent-only) permanently removes `accounts/{uid}`, `users/{uid}/settings`, all children, and each child's `subscriptions`, `history`, `hiddenVideos`, and `usage` subcollections. Wired directly to the **"Delete All Data"** button on `/privacy` with confirmation.
- **Feature 11 — Observability & Structured Logging** (`backend/src/utils/logger.js`, `backend/index.js`):
  - JSON structured request logger with `X-Request-Id`, latency ms, status codes, secret/password/token redaction (`redact()`), and parent-only `GET /api/metrics`.
- **Feature 12 — Grounded AI Parent Assistant** (`backend/src/routes/assistant.js`):
  - `POST /api/assistant/ask` (parent-only, child-scoped, strictly read-only). Answers questions over authorized Firestore watch history, screen-time usage, moderation flags, and learning diversity with record citations.
- **Feature 13 — Age-Appropriate Content Intelligence** (`backend/src/services/intelligence.js`, `backend/src/routes/insights.js`):
  - Classifies videos into `science`, `math`, `language`, `creativity`, `general_knowledge`, or `entertainment`, and computes a normalized **Learning Diversity Score** (`0–100`) exposed via parent-only `GET /api/insights?childId=...`.
- **Final Executed Test Results (2026-12-24):**
  - `backend`: **50/50 passed** (8 suites, `4.77s`).
  - `parent-dashboard`: `tsc --noEmit` exit `0`, **4/4 passed**.
  - `child-app`: `tsc --noEmit` exit `0`, **5/5 passed**.
  - **Grand Total: 59/59 passed, 0 failed, 0 skipped.**

---

## 15. Known Limitations, Technical Debt & Future Improvements

1. **Plaintext Device Passwords (`backend/src/routes/auth.js`)**: Passwords in `accounts/{email}` are stored and compared in plaintext. Should be hashed with `crypto.scrypt` or `bcrypt`.
2. **JWT Fallback Secret (`authenticate.js`, `auth.js`)**: Code retains a hardcoded fallback string (`'kidtube-super-secret-key-2026'`) even though `index.js` exits if `JWT_SECRET` is unset. Same pattern for `SYNC_SECRET` in `sync.js`.
3. **Hardcoded Production URLs**: `parent-dashboard/src/app/history/page.tsx` bypasses `src/lib/api.ts` and hardcodes `https://kidtube-almy.onrender.com`.
4. **Unused Dependencies**:
   - `backend/package.json`: `@tensorflow/tfjs`, `nsfwjs`, `jpeg-js`, `axios`, `google-auth-library` (not imported in `src/`).
   - `child-app/package.json`: `@react-native-firebase/*`, `firebase` (not imported in app source).
5. **Local `YOUTUBE_API_KEY` Permission Issue**: Testing YouTube API calls from the local `backend/.env` returned `403 Permission denied on the service.` (the key either lacks YouTube Data API v3 enablement or has IP/referrer restrictions).
6. **Parent Override Bug When Logged Out of State**: `handleOverrideUnlock` in `child-app/App.tsx` sends `email` from React state, which is empty after restarting the app with a stored `kidtube_token`. Persist `kidtube_email` in `AsyncStorage` so Parent Override works after app restarts.
7. **Screen-Time Tracking Is Client-Only**: Stored in `AsyncStorage` per device, so clearing app data or switching devices resets the daily counter.
8. **Static Privacy Page Delete Button**: `parent-dashboard/src/app/privacy/page.tsx` needs a real backend account-deletion endpoint and confirmation flow before public release.
9. **Public Distribution / Branding Considerations**: `child-app/app.json` uses `"name": "YouTube"` and `App.tsx` renders the YouTube wordmark/logo, and `SafeVideoPlayer.tsx` blocks required YouTube embed branding. Rebrand before distributing publicly or publishing to app stores.
10. **Default Metadata & Unused Root File**: `parent-dashboard/src/app/layout.tsx` still has `title: "Create Next App"`. An untracked root `package-lock.json` exists in the workspace root.
11. **Zero Automated Tests**: Add unit/integration tests for backend routes (`auth`, `videos` pagination/cache invalidation, `youtube` chunking) and component tests for `MathTollbooth` and `SafeVideoPlayer` URL filtering.
