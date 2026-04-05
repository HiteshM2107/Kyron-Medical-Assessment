const params = new URLSearchParams(window.location.search);
const sessionId = params.get("sessionId") || "";

const startVoiceButtonEl = document.getElementById("startVoiceButton");
const endVoiceButtonEl = document.getElementById("endVoiceButton");
const voiceStatusEl = document.getElementById("voiceStatus");
const voiceModelEl = document.getElementById("voiceModel");
const eventLogEl = document.getElementById("eventLog");

let peerConnection = null;
let dataChannel = null;
let localStream = null;
let remoteAudio = null;

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function logEvent(title, detail = "") {
  const item = document.createElement("article");
  item.className = "voice-log-item";
  item.innerHTML = `<strong>${escapeHtml(title)}</strong>${detail ? `<br><span>${escapeHtml(detail)}</span>` : ""}`;
  eventLogEl.prepend(item);
}

async function startVoiceSession() {
  if (!sessionId) {
    logEvent("Missing session", "Open this page from the patient chat so the session context is available.");
    return;
  }

  startVoiceButtonEl.disabled = true;
  voiceStatusEl.textContent = "Starting";
  logEvent("Creating client secret");

  const tokenResponse = await fetch("/api/realtime/client-secret", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ sessionId })
  });

  const tokenPayload = await tokenResponse.json();
  if (!tokenResponse.ok) {
    voiceStatusEl.textContent = "Error";
    startVoiceButtonEl.disabled = false;
    logEvent("Failed to start", tokenPayload.error || "Could not create Realtime session.");
    return;
  }

  const ephemeralKey = tokenPayload.value;
  voiceModelEl.textContent = `${tokenPayload.model} • ${tokenPayload.voice}`;
  logEvent("Context loaded", "Patient chat context attached to the voice instructions.");

  peerConnection = new RTCPeerConnection();
  remoteAudio = document.createElement("audio");
  remoteAudio.autoplay = true;

  peerConnection.ontrack = (event) => {
    remoteAudio.srcObject = event.streams[0];
    logEvent("Audio connected", "Receiving model audio.");
  };

  dataChannel = peerConnection.createDataChannel("oai-events");
  dataChannel.addEventListener("open", () => {
    voiceStatusEl.textContent = "Live";
    logEvent("Data channel open", "Realtime session is ready.");
  });
  dataChannel.addEventListener("message", (event) => {
    try {
      const parsed = JSON.parse(event.data);
      logEvent(parsed.type || "event", parsed.type === "response.done" ? "Model finished a turn." : "");
    } catch {
      logEvent("event", event.data);
    }
  });

  localStream = await navigator.mediaDevices.getUserMedia({ audio: true });
  localStream.getTracks().forEach((track) => peerConnection.addTrack(track, localStream));

  const offer = await peerConnection.createOffer();
  await peerConnection.setLocalDescription(offer);

  const sdpResponse = await fetch("https://api.openai.com/v1/realtime/calls", {
    method: "POST",
    body: offer.sdp,
    headers: {
      Authorization: `Bearer ${ephemeralKey}`,
      "Content-Type": "application/sdp"
    }
  });

  if (!sdpResponse.ok) {
    const detail = await sdpResponse.text();
    voiceStatusEl.textContent = "Error";
    startVoiceButtonEl.disabled = false;
    logEvent("Realtime connection failed", detail);
    return;
  }

  const answer = {
    type: "answer",
    sdp: await sdpResponse.text()
  };
  await peerConnection.setRemoteDescription(answer);

  endVoiceButtonEl.disabled = false;
  logEvent("Session started", "You can now speak to the AI.");
}

function endVoiceSession() {
  if (dataChannel) {
    dataChannel.close();
    dataChannel = null;
  }
  if (peerConnection) {
    peerConnection.close();
    peerConnection = null;
  }
  if (localStream) {
    localStream.getTracks().forEach((track) => track.stop());
    localStream = null;
  }
  if (remoteAudio) {
    remoteAudio.srcObject = null;
    remoteAudio = null;
  }

  voiceStatusEl.textContent = "Ended";
  startVoiceButtonEl.disabled = false;
  endVoiceButtonEl.disabled = true;
  logEvent("Session ended");
}

startVoiceButtonEl.addEventListener("click", startVoiceSession);
endVoiceButtonEl.addEventListener("click", endVoiceSession);
