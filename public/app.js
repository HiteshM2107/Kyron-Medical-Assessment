const state = {
  sessionId: "",
  providers: [],
  offices: [],
  features: {
    llmEnabled: false,
    llmModel: ""
  },
  patient: {
    firstName: "",
    lastName: "",
    dob: "",
    phone: "",
    email: "",
    reason: "",
    smsOptIn: null
  },
  workflow: null,
  matchedProviderId: "",
  offeredSlots: [],
  selectedSlotIso: "",
  booking: null
};

const messageTemplate = document.getElementById("messageTemplate");
const messagesEl = document.getElementById("messages");
const composerEl = document.getElementById("composer");
const inputEl = document.getElementById("chatInput");
const quickActionsEl = document.getElementById("quickActions");
const providerCardEl = document.getElementById("providerCard");
const officeListEl = document.getElementById("officeList");
const patientSnapshotEl = document.getElementById("patientSnapshot");
const sessionStatusEl = document.getElementById("sessionStatus");
const voiceButtonEl = document.getElementById("voiceButton");

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function renderOffices() {
  officeListEl.innerHTML = state.offices
    .map(
      (office) => `
        <article class="office-item">
          <strong>${escapeHtml(office.name)}</strong>
          <p>${escapeHtml(office.address)}</p>
          <p>${escapeHtml(office.hours)}</p>
        </article>
      `
    )
    .join("");
}

function renderSnapshot() {
  const items = [
    {
      label: "Name",
      value: [state.patient.firstName, state.patient.lastName].filter(Boolean).join(" ") || "Pending"
    },
    { label: "DOB", value: state.patient.dob || "Pending" },
    { label: "Phone", value: state.patient.phone || "Pending" },
    { label: "Email", value: state.patient.email || "Pending" },
    { label: "Reason", value: state.patient.reason || "Pending" }
  ];

  patientSnapshotEl.innerHTML = items
    .map(
      (item) => `
        <article class="snapshot-item">
          <span class="snapshot-label">${escapeHtml(item.label)}</span>
          <strong>${escapeHtml(item.value)}</strong>
        </article>
      `
    )
    .join("");
}

function renderProviderCard() {
  const provider = state.providers.find((item) => item.id === state.matchedProviderId);
  if (!provider) {
    providerCardEl.className = "provider-card empty";
    providerCardEl.textContent =
      "Share the body part or reason for your visit and I'll route you to the right specialist.";
    return;
  }

  const slots = state.offeredSlots.length ? state.offeredSlots : provider.slots.slice(0, 4);
  providerCardEl.className = "provider-card";
  providerCardEl.innerHTML = `
    <strong>${escapeHtml(provider.name)}</strong>
    <span class="provider-meta">${escapeHtml(provider.specialty)} • ${escapeHtml(provider.office)}</span>
    <p>Matched from your visit reason: ${escapeHtml(state.patient.reason || provider.bodyPart)}</p>
    <div class="quick-actions">
      ${slots
        .slice(0, 4)
        .map((slot) => `<span class="mini-pill">${escapeHtml(slot.label)}</span>`)
        .join("")}
    </div>
  `;
}

function setQuickActions(actions) {
  quickActionsEl.innerHTML = "";
  actions.forEach((action) => {
    const button = document.createElement("button");
    button.className = "quick-chip";
    button.type = "button";
    button.textContent = action.label;
    button.addEventListener("click", () => handleAction(action));
    quickActionsEl.appendChild(button);
  });
}

function addMessage(role, html) {
  const fragment = messageTemplate.content.cloneNode(true);
  const article = fragment.querySelector(".message");
  const bubble = fragment.querySelector(".message-bubble");

  article.classList.add(role);
  bubble.innerHTML = html;

  messagesEl.appendChild(fragment);
  messagesEl.scrollTop = messagesEl.scrollHeight;
}

function applySummary(summary) {
  if (!summary) return;
  Object.assign(state.patient, summary.patient || {});
  state.workflow = summary.workflow || null;
  state.matchedProviderId = summary.matchedProvider?.id || "";
  state.booking = summary.booking || null;
  state.selectedSlotIso = summary.booking?.slotIso || state.selectedSlotIso || "";
  state.offeredSlots = summary.offeredSlots || [];
  renderSnapshot();
  renderProviderCard();
  localStorage.setItem("kyronPatientPhone", state.patient.phone || "");
}

async function sendChat({ message = "", action = null, echoUser = true } = {}) {
  if (echoUser && message) {
    addMessage("user", escapeHtml(message));
  } else if (action?.type === "slot" && action.label) {
    addMessage("user", escapeHtml(action.label));
  } else if (action?.type === "message" && action.label) {
    addMessage("user", escapeHtml(action.label));
  }

  const response = await fetch("/api/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      sessionId: state.sessionId,
      message: action?.type === "message" ? action.value : message,
      action
    })
  });

  const payload = await response.json();
  if (!response.ok) {
    addMessage("bot", escapeHtml(payload.error || "Something went wrong."));
    return;
  }

  applySummary(payload.summary);
  setQuickActions(payload.quickActions || []);
  if (payload.booking) {
    sessionStatusEl.textContent = "Booked";
  } else if (state.workflow === "schedule") {
    sessionStatusEl.textContent = "Scheduling";
  }

  addMessage("bot", payload.replyHtml);
}

async function handleVoiceHandoff() {
  if (state.features.realtimeVoiceEnabled) {
    const url = `/voice.html?sessionId=${encodeURIComponent(state.sessionId)}`;
    window.open(url, "_blank", "noopener,noreferrer");
    addMessage(
      "bot",
      `Opening a live voice session powered by OpenAI Realtime. Your current chat context will be available there.`
    );
    return;
  }

  if (!state.patient.phone) {
    addMessage("bot", "I can start the voice handoff as soon as I have a mobile number.");
    return;
  }

  voiceButtonEl.disabled = true;
  voiceButtonEl.textContent = "Starting Call...";

  const response = await fetch("/api/voice-handoff", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      sessionId: state.sessionId,
      phone: state.patient.phone
    })
  });

  const payload = await response.json();
  voiceButtonEl.disabled = false;
  voiceButtonEl.textContent = "Continue By Phone";

  if (!response.ok) {
    addMessage("bot", escapeHtml(payload.error));
    return;
  }

  applySummary(payload.summary);
  addMessage(
    "bot",
    `Voice handoff ready for <strong>${escapeHtml(payload.phone)}</strong>.<br><br>${escapeHtml(
      payload.resumeHint
    )}<br><br>Status: ${escapeHtml(payload.voice.status)}`
  );
}

async function handleAction(action) {
  if (action.type === "voice") {
    await handleVoiceHandoff();
    return;
  }

  if (action.type === "slot" || action.type === "message") {
    await sendChat({ action, echoUser: false });
    return;
  }

  await sendChat({ action, echoUser: false });
}

async function bootstrap() {
  const savedPhone = localStorage.getItem("kyronPatientPhone") || "";
  const [bootstrapResponse, sessionResponse] = await Promise.all([
    fetch("/api/bootstrap"),
    fetch("/api/session", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ phone: savedPhone })
    })
  ]);

  const bootstrapPayload = await bootstrapResponse.json();
  const sessionPayload = await sessionResponse.json();

  state.providers = bootstrapPayload.providers;
  state.offices = bootstrapPayload.offices;
  state.features = bootstrapPayload.features;
  state.sessionId = sessionPayload.sessionId;

  renderOffices();

  if (sessionPayload.resumed && sessionPayload.summary) {
    applySummary(sessionPayload.summary);
    sessionStatusEl.textContent = state.booking ? "Resumed Booking" : "Resumed";
    addMessage(
      "bot",
      `Welcome back. I found your prior session${state.patient.firstName ? ` for ${escapeHtml(state.patient.firstName)}` : ""}, so we can pick up where we left off.`
    );
  } else {
    renderSnapshot();
    renderProviderCard();
    sessionStatusEl.textContent = state.features.llmEnabled ? "LLM Live" : "Demo Mode";
    if (state.features.realtimeVoiceEnabled) {
      voiceButtonEl.textContent = "Continue By Voice";
    }
    addMessage(
      "bot",
      state.features.llmEnabled
        ? `Hi, I'm the Kyron Medical concierge. I'm connected to ${escapeHtml(
            state.features.llmModel || "OpenAI"
          )} for conversation, while scheduling stays grounded in live app logic. What can I help you with today?`
        : "Hi, I'm the Kyron Medical concierge. I can help you book an appointment, check office details, or start a refill request. Add OPENAI_API_KEY to enable the live LLM chat brain."
    );
  }

  setQuickActions([
    { type: "schedule", label: "Schedule appointment" },
    { type: "refill", label: "Prescription refill" },
    { type: "hours", label: "Office hours" }
  ]);
}

composerEl.addEventListener("submit", async (event) => {
  event.preventDefault();
  const text = inputEl.value.trim();
  if (!text) return;
  inputEl.value = "";
  inputEl.style.height = "auto";
  await sendChat({ message: text });
});

inputEl.addEventListener("input", () => {
  inputEl.style.height = "auto";
  inputEl.style.height = `${inputEl.scrollHeight}px`;
});

voiceButtonEl.addEventListener("click", handleVoiceHandoff);

bootstrap();
