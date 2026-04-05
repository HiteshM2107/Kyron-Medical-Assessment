require("dotenv").config();

const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { URL } = require("url");
const { officeLocations, providerTemplates } = require("./data/providers");
const {
  createAppointment,
  findAppointmentByDoctorAndSlot,
  isDatabaseEnabled,
  listAvailabilitySlots,
  upsertAvailabilitySlot,
  updateAvailabilitySlot
} = require("./data/db");

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || "127.0.0.1";
const PUBLIC_DIR = path.join(__dirname, "public");
const OPENAI_API_KEY = process.env.OPENAI_API_KEY || "";
const OPENAI_MODEL = process.env.OPENAI_MODEL || "gpt-4.1-mini";
const OPENAI_REALTIME_MODEL = process.env.OPENAI_REALTIME_MODEL || "gpt-realtime";
const OPENAI_REALTIME_VOICE = process.env.OPENAI_REALTIME_VOICE || "alloy";

const weekdayNames = [
  "sunday",
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday"
];

const sessions = new Map();
const sessionsByPhone = new Map();
const bookings = new Map();

function json(response, statusCode, payload) {
  response.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store"
  });
  response.end(JSON.stringify(payload));
}

function text(response, statusCode, payload, contentType = "text/plain; charset=utf-8") {
  response.writeHead(statusCode, {
    "Content-Type": contentType,
    "Cache-Control": "no-store"
  });
  response.end(payload);
}

function normalizePhone(phone = "") {
  const digits = String(phone).replace(/\D/g, "");
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith("1")) return `+${digits}`;
  return digits ? `+${digits}` : "";
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function capitalize(value = "") {
  return value ? value.charAt(0).toUpperCase() + value.slice(1).toLowerCase() : "";
}

function toDisplayDate(iso) {
  return new Intl.DateTimeFormat("en-US", {
    weekday: "long",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit"
  }).format(new Date(iso));
}

function logNotificationEvent(channel, payload) {
  console.log(
    JSON.stringify({
      type: "notification_delivery",
      channel,
      timestamp: new Date().toISOString(),
      ...payload
    })
  );
}

function applyTemplate(template, replacements) {
  return template.replace(/\{\{(\w+)\}\}/g, (_, key) => replacements[key] ?? "");
}

function generateTemplateSlots() {
  const slots = [];
  const today = new Date();
  for (let dayOffset = 1; dayOffset <= 45; dayOffset += 1) {
    const date = new Date(today);
    date.setDate(today.getDate() + dayOffset);
    for (const template of providerTemplates) {
      if (!template.days.includes(date.getDay())) continue;
      for (const time of template.times) {
        const [hours, minutes] = time.split(":").map(Number);
        const slotDate = new Date(date);
        slotDate.setHours(hours, minutes, 0, 0);
        slots.push({
          id: `${template.id}-${slotDate.toISOString()}`,
          providerId: template.id,
          iso: slotDate.toISOString(),
          label: toDisplayDate(slotDate.toISOString()),
          weekday: new Intl.DateTimeFormat("en-US", { weekday: "long" }).format(slotDate),
          partOfDay: hours < 12 ? "morning" : hours < 15 ? "midday" : "afternoon"
        });
      }
    }
  }
  return slots;
}

function buildSlotView(providerId, iso, id = `${providerId}-${iso}`) {
  const slotDate = new Date(iso);
  return {
    id,
    providerId,
    iso,
    label: toDisplayDate(iso),
    weekday: new Intl.DateTimeFormat("en-US", { weekday: "long" }).format(slotDate),
    partOfDay:
      slotDate.getHours() < 12 ? "morning" : slotDate.getHours() < 15 ? "midday" : "afternoon"
  };
}

async function getAvailableSlots(providerId) {
  if (isDatabaseEnabled()) {
    const rows = await listAvailabilitySlots({
      providerId,
      startIso: new Date().toISOString(),
      availableOnly: true
    });

    return rows.map((row) => buildSlotView(row.providerId, new Date(row.slotIso).toISOString(), row.id));
  }

  const bookedIsos = new Set(
    Array.from(bookings.values())
      .filter((booking) => booking.providerId === providerId)
      .map((booking) => booking.slotIso)
  );

  return generateTemplateSlots().filter(
    (slot) => slot.providerId === providerId && !bookedIsos.has(slot.iso)
  );
}

function getProviderById(providerId = "") {
  return providerTemplates.find((provider) => provider.id === providerId) || null;
}

function findMatchedProvider(reason = "") {
  const normalized = reason.toLowerCase();
  let bestMatch = null;
  let bestScore = 0;

  for (const provider of providerTemplates) {
    let score = 0;
    for (const keyword of provider.focus) {
      if (normalized.includes(keyword)) {
        score += keyword.includes(" ") ? 3 : 2;
      }
    }
    if (normalized.includes(provider.specialty.toLowerCase())) score += 4;
    if (score > bestScore) {
      bestScore = score;
      bestMatch = provider;
    }
  }

  return bestScore > 0 ? bestMatch : null;
}

function extractName(text = "") {
  const match = text.match(/\b(?:i am|i'm|my name is)\s+([a-z]+)\s+([a-z]+)\b/i);
  if (!match) return null;
  return {
    firstName: capitalize(match[1]),
    lastName: capitalize(match[2])
  };
}

function extractDob(text = "") {
  const match = text.match(/\b(\d{1,2}\/\d{1,2}\/\d{2,4}|\d{4}-\d{2}-\d{2})\b/);
  return match ? match[1] : "";
}

function extractEmail(text = "") {
  const match = text.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i);
  return match ? match[0].toLowerCase() : "";
}

function extractPhone(text = "") {
  const digits = text.replace(/\D/g, "");
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith("1")) return `+${digits}`;
  return "";
}

function inferReason(text = "") {
  const lower = text.toLowerCase();
  const patterns = [
    /(?:appointment for|coming in for|need help with|because of|for my)\s+(.+)/i,
    /(?:schedule|book)\s+(?:an?\s+)?appointment\s+(.+)/i
  ];
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (match) return match[1].trim();
  }
  if (/\b(hand|wrist|thumb|finger|knee|leg|ankle|foot|hip|back|spine|neck|shoulder|eye|vision)\b/i.test(lower)) {
    return text.trim();
  }
  return "";
}

function detectIntent(text = "") {
  const lower = text.toLowerCase();
  if (/\b(refill|prescription|medication)\b/.test(lower)) return "refill";
  if (/\b(hour|hours|address|location|office|where are you)\b/.test(lower)) return "hours";
  if (/\b(schedule|appointment|book|visit|see a doctor)\b/.test(lower)) return "schedule";
  return "unknown";
}

function parseSmsOptIn(text = "") {
  const lower = text.toLowerCase();
  if (/\b(yes|yeah|yep|sure|okay|ok|text me|opt in|please do)\b/.test(lower)) return true;
  if (/\b(no|nope|skip|do not|don't|dont)\b/.test(lower)) return false;
  return null;
}

function normalizeSlotFilters(text = "") {
  const lower = text.toLowerCase();
  const weekday = weekdayNames.find((day) => lower.includes(day)) || "";
  let partOfDay = "";
  if (/\bmorning\b/.test(lower)) partOfDay = "morning";
  if (/\bafternoon\b/.test(lower) || /\bpm\b/.test(lower)) partOfDay = "afternoon";
  if (/\bmidday\b|\bnoon\b/.test(lower)) partOfDay = "midday";
  return { weekday, partOfDay };
}

function defaultState(phone = "") {
  return {
    patient: {
      firstName: "",
      lastName: "",
      dob: "",
      phone,
      email: "",
      reason: "",
      smsOptIn: null
    },
    workflow: null,
    matchedProviderId: "",
    selectedSlotIso: "",
    offeredSlots: [],
    bookingId: "",
    messages: []
  };
}

function createSession(initialPhone = "") {
  const phone = normalizePhone(initialPhone);
  if (phone && sessionsByPhone.has(phone)) {
    const existing = sessions.get(sessionsByPhone.get(phone));
    if (existing) {
      existing.updatedAt = new Date().toISOString();
      return { session: existing, resumed: true };
    }
  }

  const id = crypto.randomUUID();
  const session = {
    id,
    phone,
    state: defaultState(phone),
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };

  sessions.set(id, session);
  if (phone) sessionsByPhone.set(phone, id);
  return { session, resumed: false };
}

function getOfferedSlots(session) {
  return session.state.offeredSlots || [];
}

function sessionSummary(session) {
  const patient = session.state.patient || {};
  const matchedProvider = getProviderById(session.state.matchedProviderId);
  const booking = session.state.bookingId ? bookings.get(session.state.bookingId) : null;
  const recentMessages = (session.state.messages || []).slice(-6);

  return {
    patient,
    workflow: session.state.workflow,
    matchedProvider,
    booking,
    offeredSlots: getOfferedSlots(session),
    recentMessages
  };
}

function buildRealtimeInstructions(session) {
  const summary = sessionSummary(session);
  const patientName = [summary.patient.firstName, summary.patient.lastName].filter(Boolean).join(" ");
  const bookingLine = summary.booking
    ? `Current booking: ${summary.booking.providerName} on ${summary.booking.slotLabel} at ${summary.booking.office}.`
    : "No appointment is currently booked.";

  return [
    "You are the Kyron Medical voice concierge.",
    "You help with administrative tasks such as scheduling, appointment logistics, office hours, refill routing, and conversation continuity.",
    "Do not provide medical advice, diagnosis, treatment recommendations, or misleading clinical guidance.",
    "If there is an emergency, tell the patient to call 911 or seek immediate human clinical support.",
    "Keep responses warm, brief, and phone-friendly.",
    patientName ? `Patient name: ${patientName}.` : "Patient name is not fully collected yet.",
    summary.patient.dob ? `Patient DOB: ${summary.patient.dob}.` : "Patient DOB not yet collected.",
    summary.patient.reason ? `Visit reason: ${summary.patient.reason}.` : "Visit reason not yet collected.",
    bookingLine
  ].join(" ");
}

function buildRealtimeSessionConfig(session) {
  return {
    session: {
      type: "realtime",
      model: OPENAI_REALTIME_MODEL,
      instructions: buildRealtimeInstructions(session),
      audio: {
        output: {
          voice: OPENAI_REALTIME_VOICE
        }
      }
    }
  };
}

function updateSessionPhoneIndex(session) {
  const normalized = normalizePhone(session.state.patient?.phone || session.phone || "");
  if (normalized) {
    session.phone = normalized;
    session.state.patient.phone = normalized;
    sessionsByPhone.set(normalized, session.id);
  }
}

function getMissingIntakeField(patient) {
  const order = [
    ["firstName", "What is the patient's first name?"],
    ["lastName", "What is the patient's last name?"],
    ["dob", "What is the patient's date of birth?"],
    ["phone", "What is the best mobile number for reminders and voice handoff?"],
    ["email", "What email should I send the confirmation to?"],
    ["reason", "What body part or reason should I schedule for?"]
  ];
  return order.find(([field]) => !patient[field]) || null;
}

function setOfferedSlots(session, slots) {
  session.state.offeredSlots = slots;
}

function buildQuickActionsFromTypes(types, session) {
  const offeredSlots = getOfferedSlots(session);
  const actions = [];

  for (const type of types) {
    if (type === "schedule") actions.push({ type: "schedule", label: "Schedule appointment" });
    if (type === "refill") actions.push({ type: "refill", label: "Prescription refill" });
    if (type === "hours") actions.push({ type: "hours", label: "Office hours" });
    if (type === "voice") actions.push({ type: "voice", label: "Continue by phone" });
    if (type === "new-schedule") actions.push({ type: "new-schedule", label: "Book another visit" });
    if (type === "slots") {
      offeredSlots.slice(0, 6).forEach((slot, index) => {
        actions.push({
          type: "slot",
          label: `${index + 1}. ${slot.label}`,
          value: slot.iso
        });
      });
    }
  }

  return actions;
}

function bookingPayload({ patient, provider, slotIso, reason, smsOptIn, sessionId }) {
  return {
    id: crypto.randomUUID(),
    sessionId,
    patient,
    providerId: provider.id,
    providerName: provider.name,
    specialty: provider.specialty,
    office: provider.office,
    slotIso,
    slotLabel: toDisplayDate(slotIso),
    reason,
    smsOptIn,
    createdAt: new Date().toISOString()
  };
}

async function parseBody(request) {
  return new Promise((resolve, reject) => {
    let raw = "";
    request.on("data", (chunk) => {
      raw += chunk;
      if (raw.length > 1_000_000) reject(new Error("Request too large"));
    });
    request.on("end", () => {
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (error) {
        reject(error);
      }
    });
    request.on("error", reject);
  });
}

async function sendResendEmail(booking) {
  if (!process.env.RESEND_API_KEY || !process.env.RESEND_FROM_EMAIL) {
    return { status: "demo_skipped", provider: "resend" };
  }

  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      from: process.env.RESEND_FROM_EMAIL,
      to: [booking.patient.email],
      subject: "Kyron Medical appointment confirmation",
      html: `
        <h2>Your appointment is booked</h2>
        <p>Hello ${booking.patient.firstName},</p>
        <p>Your appointment with ${booking.providerName} is confirmed for <strong>${booking.slotLabel}</strong>.</p>
        <p>Reason for visit: ${booking.reason}</p>
        <p>Office: ${booking.office}</p>
      `
    })
  });

  if (!response.ok) {
    const detail = await response.text();
    return { status: "failed", provider: "resend", detail };
  }

  return { status: "sent", provider: "resend" };
}

async function sendTwilioText(booking) {
  if (
    !process.env.TWILIO_ACCOUNT_SID ||
    !process.env.TWILIO_AUTH_TOKEN ||
    !process.env.TWILIO_FROM_NUMBER
  ) {
    return { status: "demo_skipped", provider: "twilio" };
  }

  const smsTemplate =
    process.env.TWILIO_SMS_TEMPLATE ||
    "Kyron Medical: your appointment with {{providerName}} is booked for {{slotLabel}} at {{office}}.";
  const smsBody = applyTemplate(smsTemplate, {
    firstName: booking.patient.firstName,
    lastName: booking.patient.lastName,
    providerName: booking.providerName,
    slotLabel: booking.slotLabel,
    office: booking.office,
    reason: booking.reason,
    phone: booking.patient.phone
  });

  const body = new URLSearchParams({
    To: booking.patient.phone,
    From: process.env.TWILIO_FROM_NUMBER,
    Body: smsBody
  });

  const auth = Buffer.from(
    `${process.env.TWILIO_ACCOUNT_SID}:${process.env.TWILIO_AUTH_TOKEN}`
  ).toString("base64");

  const response = await fetch(
    `https://api.twilio.com/2010-04-01/Accounts/${process.env.TWILIO_ACCOUNT_SID}/Messages.json`,
    {
      method: "POST",
      headers: {
        Authorization: `Basic ${auth}`,
        "Content-Type": "application/x-www-form-urlencoded"
      },
      body
    }
  );

  if (!response.ok) {
    const detail = await response.text();
    logNotificationEvent("sms", {
      provider: "twilio",
      status: "failed",
      bookingId: booking.id,
      to: booking.patient.phone,
      detail
    });
    return { status: "failed", provider: "twilio", detail };
  }

  const payload = await response.json();
  logNotificationEvent("sms", {
    provider: "twilio",
    status: payload.status || "queued",
    bookingId: booking.id,
    to: booking.patient.phone,
    sid: payload.sid || "",
    errorCode: payload.error_code || null,
    errorMessage: payload.error_message || null
  });

  return {
    status: "sent",
    provider: "twilio",
    sid: payload.sid || "",
    twilioStatus: payload.status || "queued"
  };
}

async function performBooking({ session, providerId, slotIso, patient, reason, smsOptIn }) {
  const provider = getProviderById(providerId);
  if (!provider) {
    return { ok: false, statusCode: 400, error: "Provider not found" };
  }

  if (isDatabaseEnabled()) {
    const existingAppointment = await findAppointmentByDoctorAndSlot({
      doctorId: provider.id,
      slotIso
    });

    if (existingAppointment) {
      return {
        ok: false,
        statusCode: 409,
        error: "That slot was just taken. Please choose another time."
      };
    }
  }

  const openSlots = await getAvailableSlots(provider.id);
  const slot = openSlots.find((item) => item.iso === slotIso);
  if (!slot) {
    return { ok: false, statusCode: 409, error: "That slot is no longer available." };
  }

  const booking = bookingPayload({
    patient,
    provider,
    slotIso: slot.iso,
    reason,
    smsOptIn,
    sessionId: session.id
  });

  if (isDatabaseEnabled()) {
    const inserted = await createAppointment({
      id: booking.id,
      sessionId: session.id,
      doctorId: provider.id,
      slotIso: slot.iso,
      patient,
      reason,
      smsOptIn
    });

    if (!inserted.ok && inserted.conflict) {
      return {
        ok: false,
        statusCode: 409,
        error: "That slot was just taken. Please choose another time."
      };
    }
  }

  bookings.set(booking.id, booking);
  session.state.patient = {
    ...session.state.patient,
    ...patient,
    phone: normalizePhone(patient?.phone || session.state.patient?.phone || "")
  };
  session.state.workflow = "schedule";
  session.state.bookingId = booking.id;
  session.state.selectedSlotIso = slot.iso;
  session.state.matchedProviderId = provider.id;
  session.state.offeredSlots = [slot];
  updateSessionPhoneIndex(session);
  session.updatedAt = new Date().toISOString();

  const emailResult = await sendResendEmail(booking);
  const textResult = booking.smsOptIn ? await sendTwilioText(booking) : { status: "skipped" };

  return {
    ok: true,
    booking,
    delivery: {
      email: emailResult,
      text: textResult
    }
  };
}

async function initiateVoiceCall(session, phone) {
  if (
    !process.env.TWILIO_ACCOUNT_SID ||
    !process.env.TWILIO_AUTH_TOKEN ||
    !process.env.TWILIO_VOICE_FROM_NUMBER ||
    !process.env.VOICE_WEBHOOK_URL
  ) {
    return {
      status: "demo_queued",
      provider: "kyron-demo",
      note: "Add Twilio voice credentials and a production voice AI webhook to place live calls."
    };
  }

  const summary = encodeURIComponent(JSON.stringify(sessionSummary(session)));
  const webhookUrl = `${process.env.VOICE_WEBHOOK_URL}?sessionId=${session.id}&summary=${summary}`;
  const body = new URLSearchParams({
    To: phone,
    From: process.env.TWILIO_VOICE_FROM_NUMBER,
    Url: webhookUrl
  });
  const auth = Buffer.from(
    `${process.env.TWILIO_ACCOUNT_SID}:${process.env.TWILIO_AUTH_TOKEN}`
  ).toString("base64");

  const response = await fetch(
    `https://api.twilio.com/2010-04-01/Accounts/${process.env.TWILIO_ACCOUNT_SID}/Calls.json`,
    {
      method: "POST",
      headers: {
        Authorization: `Basic ${auth}`,
        "Content-Type": "application/x-www-form-urlencoded"
      },
      body
    }
  );

  if (!response.ok) {
    const detail = await response.text();
    return { status: "failed", provider: "twilio-voice", detail };
  }

  return { status: "queued", provider: "twilio-voice" };
}

function deterministicInterpret(message, session) {
  const name = extractName(message) || {};
  let reason = inferReason(message);
  let phone = extractPhone(message);
  let email = extractEmail(message);
  let dob = extractDob(message);
  const slotFilters = normalizeSlotFilters(message);
  const slotIndexMatch = message.match(/\b([1-6])\b/);
  let firstName = name.firstName || "";
  let lastName = name.lastName || "";
  const missingField = getMissingIntakeField(session.state.patient)?.[0] || "";
  const trimmed = message.trim();
  const isSingleToken = /^[A-Za-z'-]+$/.test(trimmed);

  if (!firstName && !lastName && !dob && !phone && !email && !reason) {
    if (missingField === "firstName" && isSingleToken) firstName = capitalize(trimmed);
    if (missingField === "lastName" && isSingleToken) lastName = capitalize(trimmed);
    if (missingField === "reason") reason = trimmed;
  }

  return {
    intent: detectIntent(message),
    patient_updates: {
      firstName,
      lastName,
      dob,
      phone,
      email,
      reason
    },
    schedule_request: {
      weekday: slotFilters.weekday,
      partOfDay: slotFilters.partOfDay,
      slotIndex: slotIndexMatch ? Number(slotIndexMatch[1]) : null,
      slotIso: getOfferedSlots(session).find((slot) => slot.iso === message)?.iso || "",
      smsOptIn: parseSmsOptIn(message)
    },
    user_wants_voice: /\b(call me|phone call|continue by phone|call instead|voice)\b/i.test(message),
    should_reset_scheduling: /\b(start over|book another|new appointment|different appointment)\b/i.test(message)
  };
}

async function interpretWithOpenAI(message, session) {
  const systemPrompt = `
You are extracting structured state updates for a Kyron Medical patient concierge.
This assistant is only for administrative tasks like scheduling, office information, refill routing, and voice handoff.
Never give medical advice, triage recommendations beyond directing emergencies to 911 or urgent care staff, diagnoses, or treatment guidance.

Return strict JSON only.
Use the current session state to infer what the patient is answering.
If the user is replying with a single value like a phone number or DOB, map it to the most likely missing intake field.
If the user asks for a weekday like Tuesday or a time window like morning, populate slot filters.
If the user picks a numbered slot like 1 or 2, set slotIndex.
If intent is unclear, use "unknown".
`.trim();

  const response = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${OPENAI_API_KEY}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      model: OPENAI_MODEL,
      input: [
        {
          role: "system",
          content: [{ type: "input_text", text: systemPrompt }]
        },
        {
          role: "user",
          content: [
            {
              type: "input_text",
              text: JSON.stringify({
                message,
                session: sessionSummary(session),
                offeredSlots: getOfferedSlots(session)
              })
            }
          ]
        }
      ],
      text: {
        format: {
          type: "json_schema",
          name: "chat_interpretation",
          schema: {
            type: "object",
            additionalProperties: false,
            properties: {
              intent: {
                type: "string",
                enum: ["schedule", "hours", "refill", "unknown"]
              },
              patient_updates: {
                type: "object",
                additionalProperties: false,
                properties: {
                  firstName: { type: "string" },
                  lastName: { type: "string" },
                  dob: { type: "string" },
                  phone: { type: "string" },
                  email: { type: "string" },
                  reason: { type: "string" }
                },
                required: ["firstName", "lastName", "dob", "phone", "email", "reason"]
              },
              schedule_request: {
                type: "object",
                additionalProperties: false,
                properties: {
                  weekday: { type: "string" },
                  partOfDay: { type: "string" },
                  slotIndex: { anyOf: [{ type: "integer" }, { type: "null" }] },
                  slotIso: { type: "string" },
                  smsOptIn: { anyOf: [{ type: "boolean" }, { type: "null" }] }
                },
                required: ["weekday", "partOfDay", "slotIndex", "slotIso", "smsOptIn"]
              },
              user_wants_voice: { type: "boolean" },
              should_reset_scheduling: { type: "boolean" }
            },
            required: [
              "intent",
              "patient_updates",
              "schedule_request",
              "user_wants_voice",
              "should_reset_scheduling"
            ]
          },
          strict: true
        }
      }
    })
  });

  if (!response.ok) {
    const detail = await response.text();
    throw new Error(`OpenAI error: ${detail}`);
  }

  const payload = await response.json();
  const outputText = payload.output_text;
  return JSON.parse(outputText);
}

async function interpretMessage(message, session) {
  if (!OPENAI_API_KEY) {
    return { ...deterministicInterpret(message, session), llmMode: "disabled" };
  }

  try {
    return { ...(await interpretWithOpenAI(message, session)), llmMode: "live" };
  } catch (error) {
    return { ...deterministicInterpret(message, session), llmMode: "fallback", llmError: error.message };
  }
}

function applyPatientUpdates(session, patientUpdates) {
  const current = session.state.patient;
  if (patientUpdates.firstName) current.firstName = capitalize(patientUpdates.firstName);
  if (patientUpdates.lastName) current.lastName = capitalize(patientUpdates.lastName);
  if (patientUpdates.dob) current.dob = patientUpdates.dob;
  if (patientUpdates.email) current.email = patientUpdates.email.toLowerCase();
  if (patientUpdates.phone) current.phone = normalizePhone(patientUpdates.phone);
  if (patientUpdates.reason) current.reason = patientUpdates.reason.trim();
  updateSessionPhoneIndex(session);
}

function renderOfficeReply() {
  return `Here are the current office locations and hours.<br><br>${officeLocations
    .map((office) => `<strong>${escapeHtml(office.name)}</strong><br>${escapeHtml(office.address)}<br>${escapeHtml(office.hours)}`)
    .join("<br><br>")}`;
}

function renderSlotsReply(provider, slots, intro) {
  return `${intro}<br><br><strong>Open times:</strong><br>${slots
    .slice(0, 6)
    .map((slot, index) => `${index + 1}. ${escapeHtml(slot.label)}`)
    .join("<br>")}<br><br>You can pick one of these, or ask for a weekday like "Tuesday morning."`;
}

function getAvailabilityWindow(days = 60) {
  const start = new Date();
  const end = new Date();
  end.setDate(end.getDate() + days);
  return {
    startIso: start.toISOString(),
    endIso: end.toISOString()
  };
}

async function getAdminAvailabilitySnapshot() {
  if (!isDatabaseEnabled()) {
    return {
      dbEnabled: false,
      providers: providerTemplates.map((provider) => ({
        ...provider,
        slots: []
      }))
    };
  }

  const { startIso, endIso } = getAvailabilityWindow(60);
  const rows = await listAvailabilitySlots({ startIso, endIso });
  const rowsByProvider = new Map();

  rows.forEach((row) => {
    const list = rowsByProvider.get(row.providerId) || [];
    list.push({
      id: row.id,
      providerId: row.providerId,
      slotIso: new Date(row.slotIso).toISOString(),
      label: toDisplayDate(row.slotIso),
      isAvailable: row.isAvailable
    });
    rowsByProvider.set(row.providerId, list);
  });

  return {
    dbEnabled: true,
    providers: providerTemplates.map((provider) => ({
      ...provider,
      slots: rowsByProvider.get(provider.id) || []
    }))
  };
}

async function buildChatReply(session, message, action = null) {
  const normalizedMessage = action?.type === "slot" && action.value ? action.value : message;

  if (action?.type === "schedule" || action?.type === "new-schedule") {
    const preservedPatient = {
      ...session.state.patient,
      reason: "",
      smsOptIn: null
    };
    session.state = {
      ...defaultState(session.phone),
      patient: preservedPatient
    };
    session.state.workflow = "schedule";
    return {
      replyHtml:
        "Let's schedule your visit. I'll gather a few details and then suggest the best available times.",
      quickActions: buildQuickActionsFromTypes(["hours", "refill"], session)
    };
  }

  if (action?.type === "hours") {
    session.state.workflow = "hours";
    return {
      replyHtml: renderOfficeReply(),
      quickActions: buildQuickActionsFromTypes(["schedule", "refill", "voice"], session)
    };
  }

  if (action?.type === "refill") {
    session.state.workflow = "refill";
    return {
      replyHtml:
        "I can help start that refill request. For safety, I can't provide medical advice or promise approval, but I can route the request to the practice team.<br><br>Please share the medication name, pharmacy, and your preferred callback number.",
      quickActions: buildQuickActionsFromTypes(["schedule", "hours", "voice"], session)
    };
  }

  if (normalizedMessage) {
    session.state.messages.push({ role: "user", text: normalizedMessage });
  }

  const interpretation = await interpretMessage(normalizedMessage || "", session);
  applyPatientUpdates(session, interpretation.patient_updates || {});

  if (!session.state.workflow || session.state.workflow === "hours") {
    if (interpretation.intent !== "unknown") session.state.workflow = interpretation.intent;
  }
  if (!session.state.workflow) session.state.workflow = "schedule";

  if (interpretation.should_reset_scheduling) {
    session.state.matchedProviderId = "";
    session.state.selectedSlotIso = "";
    session.state.offeredSlots = [];
    session.state.bookingId = "";
    session.state.patient.reason = "";
    session.state.patient.smsOptIn = null;
    session.state.workflow = "schedule";
  }

  if (interpretation.user_wants_voice) {
    return {
      replyHtml:
        "I can continue this conversation by phone with the same context. Use the Continue By Phone button whenever you're ready.",
      quickActions: buildQuickActionsFromTypes(["voice", "hours"], session),
      meta: { llmMode: interpretation.llmMode, llmError: interpretation.llmError || "" }
    };
  }

  if (session.state.workflow === "hours") {
    return {
      replyHtml: renderOfficeReply(),
      quickActions: buildQuickActionsFromTypes(["schedule", "refill", "voice"], session),
      meta: { llmMode: interpretation.llmMode, llmError: interpretation.llmError || "" }
    };
  }

  if (session.state.workflow === "refill") {
    return {
      replyHtml:
        "I can help start that refill request. For safety, I can't provide medical advice or confirm whether a refill will be approved.<br><br>Please share the medication name, pharmacy, and your preferred callback number, and I will route it to the staff.",
      quickActions: buildQuickActionsFromTypes(["schedule", "hours", "voice"], session),
      meta: { llmMode: interpretation.llmMode, llmError: interpretation.llmError || "" }
    };
  }

  const missing = getMissingIntakeField(session.state.patient);
  if (missing) {
    return {
      replyHtml: missing[1],
      quickActions: buildQuickActionsFromTypes(["hours", "refill"], session),
      meta: { llmMode: interpretation.llmMode, llmError: interpretation.llmError || "" }
    };
  }

  if (!session.state.matchedProviderId) {
    const provider = findMatchedProvider(session.state.patient.reason);
    if (!provider) {
      return {
        replyHtml:
          "I'm sorry, but this practice does not currently treat that body part. I can still share office details or help route you to the right team.",
        quickActions: buildQuickActionsFromTypes(["hours", "new-schedule", "voice"], session),
        meta: { llmMode: interpretation.llmMode, llmError: interpretation.llmError || "" }
      };
    }

    session.state.matchedProviderId = provider.id;
    const defaultSlots = (await getAvailableSlots(provider.id)).slice(0, 8);
    if (!defaultSlots.length) {
      setOfferedSlots(session, []);
      return {
        replyHtml: `I found the right provider, <strong>${escapeHtml(provider.name)}</strong>, but there are currently no open appointment times loaded for that specialty. Staff can add more availability, or I can help you continue by phone.`,
        quickActions: buildQuickActionsFromTypes(["voice", "hours", "new-schedule"], session),
        meta: { llmMode: interpretation.llmMode, llmError: interpretation.llmError || "" }
      };
    }
    setOfferedSlots(session, defaultSlots);
    return {
      replyHtml: renderSlotsReply(
        provider,
        defaultSlots,
        `Based on "${escapeHtml(session.state.patient.reason)}," the best clinical match is <strong>${escapeHtml(provider.name)}</strong> in ${escapeHtml(provider.specialty)}.`
      ),
      quickActions: buildQuickActionsFromTypes(["slots", "voice"], session),
      meta: { llmMode: interpretation.llmMode, llmError: interpretation.llmError || "" }
    };
  }

  const provider = getProviderById(session.state.matchedProviderId);
  const openSlots = await getAvailableSlots(provider.id);
  if (!openSlots.length) {
    setOfferedSlots(session, []);
    session.state.selectedSlotIso = "";
    return {
      replyHtml: `There are currently no open appointment times for <strong>${escapeHtml(provider.name)}</strong>. Staff may have just updated availability. I can keep helping here, or you can continue by phone.`,
      quickActions: buildQuickActionsFromTypes(["voice", "hours", "new-schedule"], session),
      meta: { llmMode: interpretation.llmMode, llmError: interpretation.llmError || "" }
    };
  }

  if (!session.state.selectedSlotIso) {
    let candidateSlots = openSlots;
    const { weekday, partOfDay, slotIndex, slotIso, smsOptIn } = interpretation.schedule_request;
    if (smsOptIn !== null) session.state.patient.smsOptIn = smsOptIn;

    if (weekday || partOfDay) {
      candidateSlots = openSlots.filter((slot) => {
        const weekdayOk = !weekday || slot.weekday.toLowerCase() === weekday;
        const partOk = !partOfDay || slot.partOfDay === partOfDay;
        return weekdayOk && partOk;
      });

      if (!candidateSlots.length) {
        return {
          replyHtml: `I don't see an open ${escapeHtml(partOfDay || "")} ${escapeHtml(weekday || "")} slot for <strong>${escapeHtml(provider.name)}</strong> in the next 45 days. Want the next best options instead?`,
          quickActions: buildQuickActionsFromTypes(["voice"], session),
          meta: { llmMode: interpretation.llmMode, llmError: interpretation.llmError || "" }
        };
      }

      candidateSlots = candidateSlots.slice(0, 8);
      setOfferedSlots(session, candidateSlots);
      return {
        replyHtml: renderSlotsReply(
          provider,
          candidateSlots,
          `I found ${weekday ? `${capitalize(weekday)} ` : ""}${partOfDay ? `${partOfDay} ` : ""}options for <strong>${escapeHtml(provider.name)}</strong>.`
        ),
        quickActions: buildQuickActionsFromTypes(["slots", "voice"], session),
        meta: { llmMode: interpretation.llmMode, llmError: interpretation.llmError || "" }
      };
    }

    const offeredSlots = getOfferedSlots(session);
    let chosenSlot = null;
    const attemptedSlotSelection = Boolean(slotIso || slotIndex || action?.type === "slot");
    if (slotIso) {
      chosenSlot = offeredSlots.find((slot) => slot.iso === slotIso) || openSlots.find((slot) => slot.iso === slotIso);
    }
    if (!chosenSlot && slotIndex && offeredSlots[slotIndex - 1]) {
      chosenSlot = offeredSlots[slotIndex - 1];
    }
    if (!chosenSlot && action?.type === "slot" && action.value) {
      chosenSlot = openSlots.find((slot) => slot.iso === action.value) || null;
    }

    if (chosenSlot) {
      session.state.selectedSlotIso = chosenSlot.iso;
      return {
        replyHtml: `Perfect. I can hold <strong>${escapeHtml(chosenSlot.label)}</strong>. Would you like text reminders too? Reply yes to opt in or no to skip.`,
        quickActions: [
          { type: "message", label: "Yes, text me", value: "yes" },
          { type: "message", label: "No thanks", value: "no" },
          { type: "voice", label: "Continue by phone" }
        ],
        meta: { llmMode: interpretation.llmMode, llmError: interpretation.llmError || "" }
      };
    }

    if (attemptedSlotSelection) {
      const refreshedSlots = openSlots.slice(0, 8);
      setOfferedSlots(session, refreshedSlots);
      return {
        replyHtml: `That time is no longer available, likely because it was just booked or removed by staff. Here are the latest open times for <strong>${escapeHtml(provider.name)}</strong>.<br><br>${renderSlotsReply(provider, refreshedSlots, "Updated live availability")}`,
        quickActions: buildQuickActionsFromTypes(["slots", "voice"], session),
        meta: { llmMode: interpretation.llmMode, llmError: interpretation.llmError || "" }
      };
    }

    const defaultSlots = offeredSlots.length ? offeredSlots : openSlots.slice(0, 8);
    setOfferedSlots(session, defaultSlots);
    return {
      replyHtml: renderSlotsReply(
        provider,
        defaultSlots,
        `Here are the best currently open times for <strong>${escapeHtml(provider.name)}</strong>.`
      ),
      quickActions: buildQuickActionsFromTypes(["slots", "voice"], session),
      meta: { llmMode: interpretation.llmMode, llmError: interpretation.llmError || "" }
    };
  }

  const smsOptIn = interpretation.schedule_request.smsOptIn;
  if (session.state.patient.smsOptIn === null && smsOptIn === null) {
    return {
      replyHtml: "Would you like text reminders too? Reply yes to opt in or no to skip.",
      quickActions: [
        { type: "message", label: "Yes, text me", value: "yes" },
        { type: "message", label: "No thanks", value: "no" },
        { type: "voice", label: "Continue by phone" }
      ],
      meta: { llmMode: interpretation.llmMode, llmError: interpretation.llmError || "" }
    };
  }

  if (smsOptIn !== null) {
    session.state.patient.smsOptIn = smsOptIn;
  }

  if (session.state.patient.smsOptIn === null) {
    return {
      replyHtml: "Would you like text reminders too? Reply yes to opt in or no to skip.",
      quickActions: [
        { type: "message", label: "Yes, text me", value: "yes" },
        { type: "message", label: "No thanks", value: "no" },
        { type: "voice", label: "Continue by phone" }
      ],
      meta: { llmMode: interpretation.llmMode, llmError: interpretation.llmError || "" }
    };
  }

  const booked = await performBooking({
    session,
    providerId: session.state.matchedProviderId,
    slotIso: session.state.selectedSlotIso,
    patient: session.state.patient,
    reason: session.state.patient.reason,
    smsOptIn: session.state.patient.smsOptIn
  });

  if (!booked.ok) {
    session.state.selectedSlotIso = "";
    const refreshedSlots = (await getAvailableSlots(provider.id)).slice(0, 8);
    setOfferedSlots(session, refreshedSlots);
    return {
      replyHtml: `${escapeHtml(booked.error)} Please choose another time and I'll refresh availability.<br><br>${renderSlotsReply(provider, refreshedSlots, `Here are the latest open times for <strong>${escapeHtml(provider.name)}</strong>.`)}`,
      quickActions: buildQuickActionsFromTypes(["slots", "voice"], session),
      meta: { llmMode: interpretation.llmMode, llmError: interpretation.llmError || "" }
    };
  }

  const emailStatus =
    booked.delivery.email.status === "sent" ? "Email sent." : "Email queued for demo.";
  const textStatus =
    session.state.patient.smsOptIn && booked.delivery.text.status === "sent"
      ? "Text confirmation sent."
      : session.state.patient.smsOptIn
        ? "Text delivery is in demo mode."
        : "Text reminders skipped.";

  return {
    replyHtml:
      `You're all set.<br><br><strong>${escapeHtml(booked.booking.providerName)}</strong><br>${escapeHtml(booked.booking.slotLabel)}<br>${escapeHtml(booked.booking.office)}<br><br>${emailStatus} ${textStatus} If you want, I can now continue by phone with the same context.`,
    quickActions: buildQuickActionsFromTypes(["voice", "hours", "new-schedule"], session),
    booking: booked.booking,
    meta: { llmMode: interpretation.llmMode, llmError: interpretation.llmError || "" }
  };
}

function staticContentType(filePath) {
  if (filePath.endsWith(".html")) return "text/html; charset=utf-8";
  if (filePath.endsWith(".css")) return "text/css; charset=utf-8";
  if (filePath.endsWith(".js")) return "application/javascript; charset=utf-8";
  if (filePath.endsWith(".json")) return "application/json; charset=utf-8";
  if (filePath.endsWith(".svg")) return "image/svg+xml";
  return "application/octet-stream";
}

function serveStatic(requestPath, response) {
  const normalizedPath = requestPath === "/" ? "/index.html" : requestPath;
  const filePath = path.normalize(path.join(PUBLIC_DIR, normalizedPath));
  if (!filePath.startsWith(PUBLIC_DIR)) {
    json(response, 403, { error: "Forbidden" });
    return;
  }

  fs.readFile(filePath, (error, data) => {
    if (error) {
      json(response, 404, { error: "Not found" });
      return;
    }
    response.writeHead(200, { "Content-Type": staticContentType(filePath) });
    response.end(data);
  });
}

const server = http.createServer(async (request, response) => {
  try {
    const url = new URL(request.url, `http://${request.headers.host}`);

    if (request.method === "GET" && url.pathname === "/api/bootstrap") {
      const providers = await Promise.all(
        providerTemplates.map(async (provider) => ({
          ...provider,
          slots: (await getAvailableSlots(provider.id)).slice(0, 16)
        }))
      );

      json(response, 200, {
        providers,
        offices: officeLocations,
        features: {
          emailEnabled: Boolean(process.env.RESEND_API_KEY),
          textEnabled: Boolean(process.env.TWILIO_ACCOUNT_SID),
          voiceEnabled: Boolean(process.env.TWILIO_VOICE_FROM_NUMBER),
          llmEnabled: Boolean(OPENAI_API_KEY),
          llmModel: OPENAI_MODEL,
          dbEnabled: isDatabaseEnabled(),
          realtimeVoiceEnabled: Boolean(OPENAI_API_KEY),
          realtimeVoiceModel: OPENAI_REALTIME_MODEL,
          realtimeVoiceName: OPENAI_REALTIME_VOICE
        }
      });
      return;
    }

    if (request.method === "GET" && url.pathname === "/api/admin/bootstrap") {
      const snapshot = await getAdminAvailabilitySnapshot();
      json(response, 200, snapshot);
      return;
    }

    if (request.method === "POST" && url.pathname === "/api/session") {
      const body = await parseBody(request);
      const { session, resumed } = createSession(body.phone || "");
      json(response, 200, {
        sessionId: session.id,
        resumed,
        summary: resumed ? sessionSummary(session) : null
      });
      return;
    }

    const syncMatch =
      request.method === "POST" && url.pathname.match(/^\/api\/session\/([^/]+)\/sync$/);
    if (syncMatch) {
      const session = sessions.get(syncMatch[1]);
      if (!session) {
        json(response, 404, { error: "Session not found" });
        return;
      }

      const body = await parseBody(request);
      session.state = { ...session.state, ...body };
      updateSessionPhoneIndex(session);
      session.updatedAt = new Date().toISOString();
      json(response, 200, { ok: true });
      return;
    }

    if (request.method === "POST" && url.pathname === "/api/chat") {
      const body = await parseBody(request);
      const session = sessions.get(body.sessionId);
      if (!session) {
        json(response, 404, { error: "Session not found" });
        return;
      }

      const result = await buildChatReply(session, body.message || "", body.action || null);
      session.updatedAt = new Date().toISOString();
      session.state.messages.push({ role: "assistant", text: result.replyHtml });

      json(response, 200, {
        replyHtml: result.replyHtml,
        quickActions: result.quickActions || [],
        booking: result.booking || null,
        summary: sessionSummary(session),
        meta: result.meta || { llmMode: OPENAI_API_KEY ? "live" : "disabled", llmError: "" }
      });
      return;
    }

    if (request.method === "POST" && url.pathname === "/api/realtime/client-secret") {
      if (!OPENAI_API_KEY) {
        json(response, 400, { error: "OPENAI_API_KEY is required for Realtime voice." });
        return;
      }

      const body = await parseBody(request);
      const session = sessions.get(body.sessionId);
      if (!session) {
        json(response, 404, { error: "Session not found" });
        return;
      }

      const config = buildRealtimeSessionConfig(session);
      const openaiResponse = await fetch("https://api.openai.com/v1/realtime/client_secrets", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${OPENAI_API_KEY}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify(config)
      });

      if (!openaiResponse.ok) {
        const detail = await openaiResponse.text();
        json(response, 500, { error: "Failed to create Realtime client secret.", detail });
        return;
      }

      const payload = await openaiResponse.json();
      json(response, 200, {
        ...payload,
        model: OPENAI_REALTIME_MODEL,
        voice: OPENAI_REALTIME_VOICE,
        instructionsPreview: buildRealtimeInstructions(session)
      });
      return;
    }

    if (request.method === "POST" && url.pathname === "/api/book") {
      const body = await parseBody(request);
      const session = sessions.get(body.sessionId);
      if (!session) {
        json(response, 404, { error: "Session not found" });
        return;
      }

      const booked = await performBooking({
        session,
        providerId: body.providerId,
        slotIso: body.slotIso,
        patient: body.patient,
        reason: body.reason,
        smsOptIn: body.smsOptIn
      });

      if (!booked.ok) {
        json(response, booked.statusCode, { error: booked.error });
        return;
      }

      json(response, 200, {
        booking: booked.booking,
        delivery: booked.delivery
      });
      return;
    }

    if (request.method === "POST" && url.pathname === "/api/admin/slots") {
      if (!isDatabaseEnabled()) {
        json(response, 400, { error: "DATABASE_URL is required for the admin dashboard." });
        return;
      }

      const body = await parseBody(request);
      if (!body.providerId || !body.slotIso) {
        json(response, 400, { error: "providerId and slotIso are required." });
        return;
      }

      const provider = getProviderById(body.providerId);
      if (!provider) {
        json(response, 400, { error: "Provider not found." });
        return;
      }

      const slot = await upsertAvailabilitySlot({
        id: crypto.randomUUID(),
        providerId: body.providerId,
        slotIso: body.slotIso,
        isAvailable: body.isAvailable !== false
      });

      json(response, 200, {
        slot: {
          ...slot,
          slotIso: new Date(slot.slotIso).toISOString(),
          label: toDisplayDate(slot.slotIso)
        }
      });
      return;
    }

    const adminSlotMatch =
      request.method === "PATCH" && url.pathname.match(/^\/api\/admin\/slots\/([^/]+)$/);
    if (adminSlotMatch) {
      if (!isDatabaseEnabled()) {
        json(response, 400, { error: "DATABASE_URL is required for the admin dashboard." });
        return;
      }

      const body = await parseBody(request);
      const slot = await updateAvailabilitySlot({
        id: adminSlotMatch[1],
        isAvailable: Boolean(body.isAvailable)
      });

      if (!slot) {
        json(response, 404, { error: "Slot not found." });
        return;
      }

      json(response, 200, {
        slot: {
          ...slot,
          slotIso: new Date(slot.slotIso).toISOString(),
          label: toDisplayDate(slot.slotIso)
        }
      });
      return;
    }

    if (request.method === "POST" && url.pathname === "/api/voice-handoff") {
      const body = await parseBody(request);
      const session = sessions.get(body.sessionId);
      if (!session) {
        json(response, 404, { error: "Session not found" });
        return;
      }

      const phone = normalizePhone(body.phone || session.state.patient?.phone || "");
      if (!phone) {
        json(response, 400, { error: "A phone number is required before starting voice handoff." });
        return;
      }

      session.state.patient.phone = phone;
      updateSessionPhoneIndex(session);
      session.updatedAt = new Date().toISOString();

      const voice = await initiateVoiceCall(session, phone);
      json(response, 200, {
        voice,
        phone,
        resumeHint:
          "If the call drops, calling back from the same number can restore context from this session.",
        summary: sessionSummary(session)
      });
      return;
    }

    if (request.method === "GET" && url.pathname === "/api/voice/twiml") {
      const sessionId = url.searchParams.get("sessionId");
      const session = sessionId ? sessions.get(sessionId) : null;
      const patientName = session?.state?.patient?.firstName || "there";
      const safeSummary = session?.state?.patient?.reason
        ? `I have your intake on file and know this call is related to ${session.state.patient.reason}.`
        : "I can help you continue your scheduling conversation.";

      text(
        response,
        200,
        `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Say voice="Polly.Joanna">Hello ${patientName}. This is the Kyron Medical voice concierge. ${safeSummary} For this demo, connect this webhook to your production voice AI provider so the conversation can continue live with the same context.</Say>
</Response>`,
        "text/xml; charset=utf-8"
      );
      return;
    }

    serveStatic(url.pathname, response);
  } catch (error) {
    json(response, 500, { error: "Server error", detail: error.message });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`Kyron Medical OA app running at http://${HOST}:${PORT}`);
});
