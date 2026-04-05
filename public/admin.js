const state = {
  providers: [],
  selectedProviderId: ""
};

const providerTabsEl = document.getElementById("providerTabs");
const slotListEl = document.getElementById("slotList");
const dbStatusEl = document.getElementById("dbStatus");
const activeProviderEl = document.getElementById("activeProvider");
const refreshButtonEl = document.getElementById("refreshButton");
const addSlotFormEl = document.getElementById("addSlotForm");
const slotDateEl = document.getElementById("slotDate");
const slotTimeEl = document.getElementById("slotTime");

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function currentProvider() {
  return state.providers.find((provider) => provider.id === state.selectedProviderId) || null;
}

function renderProviders() {
  providerTabsEl.innerHTML = "";
  state.providers.forEach((provider) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `admin-provider-button${provider.id === state.selectedProviderId ? " active" : ""}`;
    button.innerHTML = `<strong>${escapeHtml(provider.name)}</strong><br><span>${escapeHtml(provider.specialty)}</span>`;
    button.addEventListener("click", () => {
      state.selectedProviderId = provider.id;
      renderProviders();
      renderSlots();
    });
    providerTabsEl.appendChild(button);
  });
}

function renderSlots() {
  const provider = currentProvider();
  if (!provider) {
    activeProviderEl.textContent = "No provider selected";
    slotListEl.innerHTML = "";
    return;
  }

  activeProviderEl.textContent = provider.name;
  slotListEl.innerHTML = provider.slots.length
    ? provider.slots
        .map(
          (slot) => `
            <article class="admin-slot-card">
              <div class="admin-slot-meta">
                <strong>${escapeHtml(slot.label)}</strong>
                <span>${slot.isAvailable ? "Available to patients" : "Hidden from patients"}</span>
              </div>
              <button class="admin-toggle ${slot.isAvailable ? "" : "off"}" data-slot-id="${escapeHtml(slot.id)}" data-next-state="${slot.isAvailable ? "false" : "true"}">
                ${slot.isAvailable ? "Mark unavailable" : "Mark available"}
              </button>
            </article>
          `
        )
        .join("")
    : `<article class="admin-slot-card"><div class="admin-slot-meta"><strong>No slots yet</strong><span>Add one using the form above.</span></div></article>`;

  slotListEl.querySelectorAll(".admin-toggle").forEach((button) => {
    button.addEventListener("click", async () => {
      await fetch(`/api/admin/slots/${button.dataset.slotId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          isAvailable: button.dataset.nextState === "true"
        })
      });
      await loadDashboard();
    });
  });
}

async function loadDashboard() {
  const response = await fetch("/api/admin/bootstrap");
  const payload = await response.json();

  state.providers = payload.providers || [];
  if (!state.selectedProviderId && state.providers.length) {
    state.selectedProviderId = state.providers[0].id;
  }
  if (!payload.dbEnabled) {
    dbStatusEl.textContent = "DB Required";
    dbStatusEl.classList.remove("subtle");
  } else {
    dbStatusEl.textContent = "RDS Ready";
  }
  renderProviders();
  renderSlots();
}

addSlotFormEl.addEventListener("submit", async (event) => {
  event.preventDefault();
  const provider = currentProvider();
  if (!provider) return;

  const slotIso = new Date(`${slotDateEl.value}T${slotTimeEl.value}:00`).toISOString();

  await fetch("/api/admin/slots", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      providerId: provider.id,
      slotIso,
      isAvailable: true
    })
  });

  addSlotFormEl.reset();
  await loadDashboard();
});

refreshButtonEl.addEventListener("click", loadDashboard);

loadDashboard();
