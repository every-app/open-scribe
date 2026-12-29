/**
 * The /api/v1 contract: every request body and query as a zod schema, and
 * every response as a TypeScript type. The Worker validates with these
 * schemas and its queries return these types, so this file is the one
 * source of truth.
 *
 * It imports nothing but zod (no Worker modules, no `@/` paths), so the
 * desktop app can import or copy it as is.
 *
 * Every route answers JSON with `cache-control: no-store`. Errors are
 * `ApiError` with 400, 401, 403, 404, 409, 502, 503 or 500. A row the caller
 * may not see is a 404, never a 403.
 */
import { z } from "zod";

// ---------------------------------------------------------------------------
// Shared

/** A built-in template's id ("general", …) or a custom one's uuid. */
export const templateIdInput = z.string().min(1).max(64);

export interface ApiError {
  /**
   * A stable code: unauthenticated, not_found, forbidden, invalid_json,
   * invalid_body, invalid_query, invalid_cursor, busy, unknown_template,
   * template_unavailable, internal_error, …
   */
  error: string;
  message?: string;
  /** zod's issues, on invalid_body and invalid_query. */
  issues?: unknown[];
}

/** DELETE routes and the like. */
export interface OkResponse {
  ok: true;
}

// ---------------------------------------------------------------------------
// Meetings

export type MeetingStatus = "recording" | "processing" | "done" | "failed";
export type Visibility = "private" | "team";
export type Speaker = "me" | "them";

export interface Attendee {
  email: string | null;
  name: string | null;
  self: boolean;
}

/** One meeting in a list. */
export interface MeetingRow {
  id: string;
  title: string;
  /** ISO 8601. */
  startsAt: string;
  endsAt: string | null;
  status: MeetingStatus;
  visibility: Visibility;
  ownerUserId: string;
  ownerEmail: string | null;
  attendeeCount: number;
  /** The caller owns it. */
  mine: boolean;
}

/** One committed transcript turn. */
export interface Segment {
  seq: number;
  startedMs: number;
  endedMs: number;
  /** "me" (microphone), "them" (system audio), null for a mixed stream. */
  speaker: Speaker | null;
  text: string;
}

/**
 * What to print for each side of the transcript, for the person asking.
 * Worked out from the meeting's calendar guests on every read (a segment's
 * `speaker` stays `me` or `them`), already cleaned: one line, at most 80
 * characters. Print them as text.
 */
export interface SpeakerLabels {
  /**
   * `me` lines: "Me" for the recorder reading their own meeting. For anyone
   * else, the recorder's name when the calendar has it, else "Note-taker".
   */
  me: string;
  /**
   * `them` lines: the one other guest's name; "Others" with several guests
   * (one audio stream, so nobody is guessed); "Them" with none.
   */
  them: string;
  /**
   * With several other guests, a line naming them once, to show above the
   * transcript: "With Dana Lee, Sam Okafor and 2 more". Else null.
   */
  guests: string | null;
}

export interface Notes {
  markdown: string;
  /** The model that wrote them ("manual" if the owner wrote them first). */
  model: string;
  generatedAt: string;
  /** When the owner last edited them; null for notes as written. */
  editedAt: string | null;
}

/** The owner's notepad. */
export interface Jottings {
  markdown: string;
  /** ISO 8601: when the person typed it. */
  updatedAt: string;
}

export interface MeetingDetail extends MeetingRow {
  attendees: Attendee[];
  /** The folders it is in that the caller can see. */
  folders: { id: string; name: string; space: Visibility }[];
  /**
   * The template the notes use, and whether it was chosen on the meeting.
   * Someone else's private template shows as `{ id: "", name: "Private
   * template", chosen: false }`.
   */
  template: { id: string; name: string; chosen: boolean };
  segments: Segment[];
  speakers: SpeakerLabels;
  notes: Notes | null;
  /** The owner's alone: null for anyone else, or before they type. */
  jottings: Jottings | null;
  /** The owner's alone: empty for anyone else. */
  shareLinks: { id: string; createdAt: string }[];
}

const attendeeInput = z
  .object({
    email: z.string().max(320).nullable().optional(),
    name: z.string().max(255).nullable().optional(),
    self: z.boolean().optional(),
  })
  .strict();

/**
 * POST /meetings → 201 `CreateMeetingResponse`.
 * `placeholderTitle: true` says the app made `title` up (no calendar event,
 * nothing typed, e.g. "Meeting at 9:56 PM"): the notes then replace it with
 * a title from the transcript. Absent, the Mac app's own stand-ins are
 * recognised; `false` keeps the title whatever it says.
 */
export const createMeetingInput = z
  .object({
    title: z.string().trim().min(1).max(255),
    placeholderTitle: z.boolean().optional(),
    startsAt: z.string().datetime({ offset: true }).optional(),
    calendarEventId: z.string().max(255).optional(),
    attendees: z.array(attendeeInput).max(200).optional(),
  })
  .strict();
export interface CreateMeetingResponse {
  id: string;
  meeting: MeetingRow;
}

/** Title and visibility (the web's server function). */
export const updateMeetingInput = z
  .object({
    title: z.string().trim().min(1).max(255).optional(),
    visibility: z.enum(["private", "team"]).optional(),
  })
  .strict();

/**
 * PATCH /meetings/:id (owner only) → `PatchMeetingResponse`.
 * `templateId` on a recording meeting picks the template for when it ends
 * (null clears the choice); on a finished one it rewrites the notes in the
 * background (`rewriting: true`), and the template is pinned only once they
 * are saved. Making a meeting private unfiles it from team folders.
 */
export const patchMeetingInput = updateMeetingInput.extend({
  templateId: templateIdInput.nullable().optional(),
});
export interface PatchMeetingResponse {
  meeting: MeetingDetail;
  rewriting: boolean;
}

/** The list filter, typed (the web's server function). */
export const listMeetingsInput = z
  .object({
    /** Only the meetings in this folder (one the caller can see). */
    folderId: z.string().uuid().optional(),
    /** Only team meetings other people own. */
    shared: z.boolean().optional(),
    /** Only the caller's own meetings. */
    mine: z.boolean().optional(),
    /** Only meetings whose title contains this (case-insensitive). */
    q: z.string().trim().min(1).max(200).optional(),
    /** Where the previous page ended (its `nextCursor`). */
    cursor: z.string().max(400).optional(),
    /** How many at most; all of them when absent. */
    limit: z.number().int().min(1).max(200).optional(),
  })
  .strict();

const flag = z
  .enum(["true", "false", "1", "0"])
  .transform((value) => value === "true" || value === "1")
  .optional();

/**
 * GET /meetings?folderId&shared&mine&q&cursor&limit → `ListMeetingsResponse`,
 * newest first. `limit` defaults to 50; `nextCursor` is null on the last page.
 */
export const listMeetingsQuery = z
  .object({
    folderId: z.string().uuid().optional(),
    shared: flag,
    mine: flag,
    q: z.string().trim().min(1).max(200).optional(),
    cursor: z.string().max(400).optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50),
  })
  .strict();
export interface ListMeetingsResponse {
  meetings: MeetingRow[];
  nextCursor: string | null;
}

/**
 * GET /search?q=&limit=&cursor= → `SearchResponse`: full-text search over
 * the meetings the caller can read (the same rules as GET /meetings), in
 * their titles, notes, transcripts, and the caller's own jottings (never a
 * teammate's). Words match by prefix, accents ignored; all words must match
 * within one field. Best match first. `limit` defaults to 20.
 */
export const searchQuery = z
  .object({
    q: z.string().trim().min(1).max(200),
    cursor: z.string().max(100).optional(),
    limit: z.coerce.number().int().min(1).max(50).default(20),
  })
  .strict();

export type SearchField = "title" | "notes" | "jottings" | "transcript";

/**
 * A short excerpt as plain text (never markup: render it as text), with the
 * matched words as [start, end) offsets into `text`, in UTF-16 code units
 * (JavaScript string indices). "…" marks where the excerpt was cut.
 */
export interface SearchSnippet {
  text: string;
  ranges: { start: number; end: number }[];
}

export interface SearchResult {
  meeting: MeetingRow;
  /** Where the best match is. */
  field: SearchField;
  snippet: SearchSnippet;
}

export interface SearchResponse {
  results: SearchResult[];
  nextCursor: string | null;
}

/** GET /meetings/:id */
export interface GetMeetingResponse {
  meeting: MeetingDetail;
}

/**
 * PUT /meetings/:id/jottings (owner only, any status) → `SaveJottingsResponse`.
 * Send the whole text with when it was typed; a save older than the stored
 * one is ignored (`applied: false`) and the answer carries what is stored.
 * `updatedAt` defaults to now; a time in the future counts as now.
 */
export const saveJottingsInput = z
  .object({
    markdown: z.string().max(100_000),
    updatedAt: z.string().datetime({ offset: true }).optional(),
  })
  .strict();
export interface SaveJottingsResponse {
  jottings: Jottings;
  applied: boolean;
}

/**
 * PUT /meetings/:id/notes (owner only) → `EditNotesResponse`; sets
 * `editedAt`. 409 `busy` while recording or while the notes are written.
 */
export const editNotesInput = z
  .object({ markdown: z.string().max(200_000) })
  .strict();
export interface EditNotesResponse {
  notes: Notes;
}

const segmentInput = z
  .object({
    seq: z.number().int().min(0),
    startedMs: z.number().int().min(0),
    endedMs: z.number().int().min(0),
    speaker: z.enum(["me", "them"]).nullable().optional(),
    text: z.string().max(10_000),
  })
  .strict();
/** The most segments one post takes; a longer backlog goes in several. */
export const MAX_SEGMENTS_PER_POST = 500;
const segmentList = z
  .array(segmentInput)
  .min(1)
  .max(
    MAX_SEGMENTS_PER_POST,
    `At most ${MAX_SEGMENTS_PER_POST} segments per request; send the rest in another.`,
  );
/**
 * POST /meetings/:id/segments: a bare array, or `{ segments: [...] }`. The
 * bare array is wrapped first, so a refusal names its reason (a union would
 * only say "Invalid input").
 */
export const appendSegmentsInput = z.preprocess(
  (raw) => (Array.isArray(raw) ? { segments: raw } : raw),
  z.object({ segments: segmentList }).strict(),
);

/** POST /meetings/:id/finish → `{ meeting: MeetingRow }`; notes follow. */
export interface FinishMeetingResponse {
  meeting: MeetingRow;
}

/** POST /meetings/:id/transcription-token → `TranscriptionToken` */
export const transcriptionTokenInput = z
  .object({
    // The microphone wants near-field noise reduction; system audio none.
    source: z.enum(["mic", "system", "mixed"]).default("mixed"),
    language: z.string().min(2).max(10).optional(),
  })
  .strict();
export interface TranscriptionToken {
  value: string;
  expiresAt: number;
  model: string;
  sampleRate: 24000;
  transport?: "workers-ai";
}

/** POST /meetings/:id/share → 201 */
export interface ShareLinkResponse {
  link: { id: string; url: string };
}

// ---------------------------------------------------------------------------
// Folders

export interface Folder {
  id: string;
  name: string;
  space: Visibility;
  defaultTemplateId: string | null;
}
export type FolderWithCount = Folder & {
  /** The folder's meetings the caller can read. */
  meetingCount: number;
};

/** GET /folders: the caller's private folders and the team's, by name. */
export interface ListFoldersResponse {
  folders: FolderWithCount[];
}

/** POST /folders → 201 `FolderResponse` */
export const createFolderInput = z
  .object({
    name: z.string().trim().min(1).max(80),
    space: z.enum(["private", "team"]),
  })
  .strict();

/**
 * PATCH /folders/:id → `FolderResponse`. Anyone on the team changes a team
 * folder; a private one is its owner's. A team folder's template must be a
 * team or built-in one (400 template_unavailable).
 */
export const updateFolderInput = z
  .object({
    name: z.string().trim().min(1).max(80).optional(),
    defaultTemplateId: z.string().min(1).max(64).nullable().optional(),
  })
  .strict();
export interface FolderResponse {
  folder: Folder | FolderWithCount;
}

/**
 * PUT /folders/:id/meetings/:meetingId → `FileMeetingResponse`. Filing the
 * caller's private meeting in a team folder shares it (`shared: true`).
 */
export interface FileMeetingResponse {
  shared: boolean;
}

// ---------------------------------------------------------------------------
// Templates

export interface Template {
  id: string;
  name: string;
  instructions: string;
  builtIn: boolean;
  visibility: Visibility;
  /** The caller owns it (false for built-ins). */
  mine: boolean;
}

/** GET /templates: built-ins first, then the caller's and the team's. */
export interface ListTemplatesResponse {
  templates: Template[];
  defaultTemplateId: string;
}

/** POST /templates → 201 `TemplateResponse` */
export const saveTemplateInput = z
  .object({
    name: z.string().trim().min(1).max(80),
    instructions: z.string().trim().min(1).max(4000),
    visibility: z.enum(["private", "team"]),
  })
  .strict();

/** PATCH /templates/:id (owner only) → `TemplateResponse` */
export const updateTemplateInput = saveTemplateInput.partial();

/** GET /templates/:id, POST /templates/:id/duplicate (201) */
export interface TemplateResponse {
  template: Template;
}

// ---------------------------------------------------------------------------
// Settings

/** The person's settings on the server; light/dark is per device. */
export interface Settings {
  defaultTemplateId: string;
}

/** PATCH /settings → `SettingsResponse`; GET answers the same. */
export const updateSettingsInput = z
  .object({ defaultTemplateId: templateIdInput.optional() })
  .strict();
export interface SettingsResponse {
  settings: Settings;
}

// ---------------------------------------------------------------------------
// Account and calendar

/**
 * Why there is no Google Calendar to connect: Scribe isn't behind a Gateway
 * (local dev), the Scribe registered on the Gateway doesn't list Google, or
 * the Gateway holds no Google client. Absent from a backend older than
 * 2026-12.
 */
export type CalendarUnavailableReason =
  | "no_gateway"
  | "not_listed"
  | "not_configured";

/**
 * Who reads the status, so a client can say who fixes it: `admin` (an owner
 * or admin of the workspace), and for them `providersUrl`, the Gateway page
 * a Google client is added on. Absent from a backend older than 2026-12.
 */
interface CalendarViewer {
  admin?: boolean;
  providersUrl?: string | null;
}

export type CalendarStatus = CalendarViewer &
  (
    | {
        available: false;
        reason?: CalendarUnavailableReason;
        /** The Gateway's own sentence on what to set and how; null when it has none. */
        setup?: string | null;
      }
    | {
        available: true;
        connected: false;
        reconnect: boolean;
        connectUrl: string;
        /**
         * What the connection lacks that Scribe now asks for: `gmail.readonly`
         * once Scribe reads mail for meeting preps (everyone allows it once).
         */
        missingScopes?: string[];
      }
    | { available: true; connected: true }
  );

/**
 * Why the events couldn't be read although the person is connected, and
 * what would change that: `reconnect` and `scope` a trip through
 * `connectUrl`; `not_configured`, `not_listed` and `api_disabled` an admin;
 * `unreachable` trying again.
 */
export type CalendarProblemReason =
  | "reconnect"
  | "scope"
  | "not_configured"
  | "not_listed"
  | "api_disabled"
  | "unreachable";

export interface CalendarProblem {
  reason: CalendarProblemReason;
  /** The Gateway's or Google's own sentence, for whoever fixes it. */
  detail: string | null;
  /** Where to connect again, for `reconnect` and `scope`. */
  connectUrl: string | null;
}

/** GET /me */
export interface MeResponse {
  user: { id: string; email: string; orgName: string | null };
  calendar: CalendarStatus;
  google: { connected: boolean; connectUrl: string | null };
}

export interface CalendarEvent {
  id: string;
  title: string;
  start: string;
  end: string;
  attendees: { email: string | null; name: string | null; self: boolean }[];
  conferenceUrl: string | null;
  location: string | null;
}

/**
 * GET /calendar/upcoming?hours=24 (1–168). 409 with `connected: false` and
 * `connectUrl` when Google isn't connected (`calendar` says why when there
 * is nothing to connect); 502 with `error` and `problem` when the events
 * can't be read.
 *
 * Each event carries `prep`: its meeting prep's state, or null when it has
 * none. Reading the list also starts preps ahead for the meetings of the
 * next 12 hours that have a guest from outside the person's domain (a few
 * at a time), so the Mac app's poll keeps them ready.
 */
export interface UpcomingResponse {
  events: (CalendarEvent & { prep: PrepSummary | null })[];
  connected: boolean;
  connectUrl?: string | null;
  calendar: CalendarStatus;
  error?: string;
  problem?: CalendarProblem;
}

// ---------------------------------------------------------------------------
// Meeting prep
//
// Before a calendar meeting: who the guests are (researched on the web with
// Context.dev, through the Gateway) and what the person's own mail says
// about them, written by the AI. One per person per calendar event, private
// to that person (it quotes their mail): a teammate never sees it, even on a
// meeting shared with the team.
//
// GET  /calendar/events/:eventId/prep → `PrepResponse`; prepares it first
//      when there is none, or when the guest list changed (`status:
//      "preparing"`; ask again every few seconds). 404 for an event that
//      isn't on the person's calendar; 409 `no_guests` for an event with
//      nobody else on it; 409 `not_connected` (with `connectUrl`) when
//      Google isn't connected.
// POST /calendar/events/:eventId/prep → `PrepResponse`: prepare it again.
// GET  /meetings/:id/prep → `PrepResponse` with the prep of the calendar
//      event the meeting was recorded from; the owner's alone (404 for
//      anyone else, and when there is none).

/**
 * - `preparing`: being written (`content` is the previous one, if any).
 * - `ready`: `content` is there.
 * - `failed`: it couldn't be written (`error`); POST to try again.
 * - `unavailable`: nothing to prepare with: neither web research nor mail
 *   (`sources` says why).
 */
export type PrepStatus = "preparing" | "ready" | "failed" | "unavailable";

/** A place a line of the prep comes from. `url` is null for a lookup with no page. */
export interface PrepSource {
  title: string;
  url: string | null;
}

/** One statement and what it comes from (always at least one source). */
export interface PrepFact {
  text: string;
  sources: PrepSource[];
}

export interface PrepPerson {
  email: string;
  name: string | null;
  /** From the person's own domain: listed, not looked up. */
  teammate: boolean;
  /** "Head of Partnerships at Acme", when a lookup matched their address. */
  headline: string | null;
  /** Their LinkedIn (or other) profile, when the match gave one. */
  profileUrl: string | null;
  company: {
    name: string;
    domain: string;
    /** One or two sentences: what it does. */
    about: string | null;
  } | null;
  /** Who they are, each line with its sources. */
  about: PrepFact[];
  /** Recent and relevant: news, posts, launches. `date` is YYYY-MM-DD. */
  recent: (PrepFact & { date: string | null })[];
  /**
   * One honest line when nothing reliable was found about them ("Nothing
   * public found for dana@…; a same-name profile at another company was
   * left out."); null otherwise.
   */
  nothingFound: string | null;
}

/** A line from the person's mail with the guests. */
export interface PrepMailPoint {
  /** What was last said, what is still open, what someone promised. */
  kind: "said" | "open" | "promised";
  text: string;
  /** YYYY-MM-DD, when the mail says. */
  date: string | null;
  /** The thread it comes from, opened in Gmail. */
  thread: { subject: string; url: string } | null;
}

export interface MeetingPrepContent {
  /** Up to three short lines to read first. */
  brief: string[];
  /** The other guests: outside ones first, then teammates. */
  people: PrepPerson[];
  /** Empty when the mail has nothing with them (or wasn't read). */
  mail: PrepMailPoint[];
  /** Outside guests left out of the research (a large meeting). */
  notResearched: number;
}

/**
 * Where a prep's material came from.
 * - research `used`: Context.dev looked the outside guests up. `skipped`:
 *   nobody to look up (only teammates). `not_set_up`: the Gateway holds no
 *   Context.dev key (`setup` says what an admin adds). `failed`: Context.dev
 *   refused or failed (`message`).
 * - mail `used`: the person's Gmail was read. `not_connected`: Scribe may
 *   not read it yet (`connectUrl` asks for it). `failed`: Gmail refused or
 *   failed (`message`).
 */
export interface PrepSources {
  research:
    | { state: "used" | "skipped" }
    | { state: "not_set_up"; setup: string }
    | { state: "failed"; message: string };
  mail:
    | { state: "used" }
    | { state: "not_connected"; connectUrl: string | null }
    | { state: "failed"; message: string };
}

/** What the last run spent: Context.dev credits and the model's tokens. */
export interface PrepCost {
  contextCredits: number;
  model: string | null;
  inputTokens: number;
  outputTokens: number;
}

/** The state of an event's prep, as the upcoming list carries it. */
export interface PrepSummary {
  status: PrepStatus;
  preparedAt: string | null;
}

export interface MeetingPrep extends PrepSummary {
  eventId: string;
  title: string;
  /** ISO 8601. */
  startsAt: string;
  /** The last one written; null before the first is ready. */
  content: MeetingPrepContent | null;
  /** Null while the first one is being prepared. */
  sources: PrepSources | null;
  cost: PrepCost | null;
  /** Why it failed, for the person; null unless `failed`. */
  error: string | null;
  /** The prep page in the web app. */
  url: string;
}

export interface PrepResponse {
  prep: MeetingPrep;
}

// ---------------------------------------------------------------------------
// Input types

export type CreateMeetingInput = z.input<typeof createMeetingInput>;
export type PatchMeetingInput = z.input<typeof patchMeetingInput>;
export type ListMeetingsQuery = z.input<typeof listMeetingsQuery>;
export type SearchQuery = z.input<typeof searchQuery>;
export type SaveJottingsInput = z.input<typeof saveJottingsInput>;
export type EditNotesInput = z.input<typeof editNotesInput>;
export type AppendSegmentsInput =
  | z.input<typeof segmentList>
  | { segments: z.input<typeof segmentList> };
export type TranscriptionTokenInput = z.input<typeof transcriptionTokenInput>;
export type CreateFolderInput = z.input<typeof createFolderInput>;
export type UpdateFolderInput = z.input<typeof updateFolderInput>;
export type SaveTemplateInput = z.input<typeof saveTemplateInput>;
export type UpdateTemplateInput = z.input<typeof updateTemplateInput>;
export type UpdateSettingsInput = z.input<typeof updateSettingsInput>;
