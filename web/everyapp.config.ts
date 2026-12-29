import { defineEveryApp } from "@every-app/sdk";

// defineEveryApp types the manifest. The Gateway's registry holds it; the
// Worker never reads it, so a fact the code needs at run time (the notes
// model) is written in the code too.
const useWorkersAi = process.env.SCRIBE_AI_PROVIDER === "workers-ai";

export default defineEveryApp({
  // The app was "talk" until 2026-11. previousIds makes the deploy rename the
  // registered app in place: same Worker (every-<org>-talk), same D1 and R2,
  // and talk.<base> keeps working (page loads redirect here; the desktop
  // app's bearer calls are served there). Removing "talk" stops serving that
  // hostname and signs out desktop apps that signed in on it.
  id: "scribe",
  build: "pnpm exec vite build --mode production",
  previousIds: ["talk"],
  name: "Scribe",
  description:
    "AI meeting notes: records meetings from your Mac, transcribes them live and writes the notes.",
  // Launcher tile (public/everyapp-icon.svg), same icon set as the other
  // Every App apps. The launcher loads it as a signed-in member, so it needs
  // no publicAssets entry.
  icon: "/everyapp-icon.svg",
  // Every member of the workspace can open it; notes are private by default.
  access: "everyone",
  resources: {
    ...(useWorkersAi ? { ai: ["AI"] } : {}),
    d1: ["DB"],
    // The desktop app's private update feed: electron-builder's
    // latest-mac.yml, zips, dmgs and blockmaps under mac/, served to members
    // by /api/v1/updates/mac/:file (src/server/updates.ts). Lowercase on
    // purpose: in everyapp 0.3.0-rc.14 a production build names the bucket
    // "every-hosted--sentinel--<binding>" until deploy rewrites it, and
    // Cloudflare refuses capitals in a bucket name. The real bucket is
    // every-talk--updates either way (resources are named after the Worker,
    // which keeps its first name through the rename to "scribe").
    r2: ["updates"],
    // Meeting preps run here (src/server/prep/run.ts): a prep takes a minute
    // or two of lookups and a model call, longer than a request's waitUntil
    // may. One prep per message; a failed one says so and is never retried.
    queues: [
      {
        name: "PREPS",
        consumer: { maxBatchSize: 1, maxBatchTimeout: 1, maxRetries: 0 },
      },
    ],
  },
  // A shared meeting page: anyone with the unguessable link reads it. The
  // route checks the token itself (src/server/meetings.ts, getSharedMeeting).
  //
  // The desktop app's API is a bearer route: Cloudflare Access lets it
  // through, the Gateway demands the desktop app's token on every method and
  // refuses a session cookie there (the web UI uses server functions, which
  // stay outside), and it is never served anonymously.
  public: [{ path: "/s/:token" }, { path: "/api/v1/**", bearer: true }],
  // The built CSS and JavaScript (and icons) that page loads; without them an outsider
  // gets it unstyled and it never hydrates. Only static files: the Gateway
  // forwards these with no identity and the Worker answers nothing else.
  publicAssets: [
    "/assets/**",
    "/favicon.svg",
    "/favicon.ico",
    "/apple-touch-icon.png",
  ],
  providers: useWorkersAi
    ? []
    : [
        {
          id: "openai",
          why: "Transcribes meetings live (Realtime) and writes the notes.",
        },
      ],
  ai: {
    // The one chat model the notes are written with (the Gateway's OpenAI
    // seed); NOTES_MODEL in src/server/notesPrompt.ts must equal it (a test
    // holds them equal).
    // First the notes model, then the model of the chunked-transcription
    // fallback (/v1/audio/transcriptions, an inference route).
    models: ["gpt-6-luna", "gpt-4o-mini-transcribe"],
    // Minting a Realtime client secret for the Mac app is not an inference
    // route: the operator also allows it with
    //   echo "/v1/realtime/client_secrets" | everyapp secret set AI_PROXY_EXTRA_ROUTES
    routes: ["/v1/realtime/client_secrets"],
  },
  capabilities: {
    members: { access: "read", why: "Shows who can see team notes." },
    // gmail.readonly (2026-12): meeting preps read the mail with a meeting's
    // guests. The Gateway refuses every call on a connection that lacks a
    // scope the app lists, so after the deploy that added it each person
    // allows Scribe again once (the Gateway's Allow page when their Google
    // connection already reads mail for another app, like OpenCRM; Google's
    // consent otherwise), and the calendar waits until they do.
    "google-workspace": {
      scopes: ["calendar.readonly", "gmail.readonly"],
      why: "Reads your calendar so the Mac app can remind you before a meeting starts, and your mail with a meeting's guests to prepare you for it.",
    },
    // Meeting preps look the outside guests up on the web: their address,
    // their name on the invite and their company's domain go to Context.dev,
    // never anything from your mail.
    context: {
      access: "read",
      why: "Looks up who a meeting's outside guests are and what their company does, to prepare you for the meeting.",
    },
  },
  // A capability at the top level is required (the app stays closed until
  // it's set up); in an optional feature it isn't. Scribe opens without
  // Google; only the calendar reminders need it.
  features: {
    calendar: {
      name: "Google Calendar and Gmail",
      why: "Reminds you before a meeting starts and offers to record it, and prepares you for it from your mail with its guests.",
      capabilities: ["google-workspace"],
      // Nothing of its own to set. Listed only because the SDK's
      // EveryAppWorkerManifest (cloudflare.config.ts) types a feature as
      // { secrets?, settings? }, which TypeScript refuses to match with an
      // object that has neither (rc.14).
      secrets: [],
    },
    research: {
      name: "Guest research with Context.dev",
      why: "Meeting preps say who the outside guests are, with sources. Without it, a prep has your mail with them only.",
      steps: [
        "Create an API key in the Context.dev dashboard (the Free plan's 1,000 credits a month cover about 30 new guests): https://context.dev/",
      ],
      capabilities: ["context"],
      secrets: [],
    },
  },
});
