# Kyron Medical — AI Patient Concierge

An AI-powered patient concierge web app built for Kyron Medical. Patients can chat with a human-like AI to schedule appointments, check office information, start refill workflows, and switch into a live browser-based voice conversation powered by OpenAI Realtime API while retaining the same session context.

The app is designed as a fast-shipping MVP with a production-minded architecture:

- conversational patient intake
- provider matching by visit reason / body part
- real-time availability lookup
- appointment booking with double-booking protection
- admin dashboard for live schedule changes
- SMS confirmation via Twilio
- browser voice handoff via OpenAI Realtime API
- AWS EC2 + Nginx + HTTPS deployment path

---

## Screenshots

### Patient Chat Experience

![Patient chat home](docs/screenshots/patient-chat-home.png)

### Scheduling Flow

![Collecting Details](docs/screenshots/patient-scheduling-flow-1.png)

![Collecting Details](docs/screenshots/patient-scheduling-flow-2.png)

![Collecting Details](docs/screenshots/patient-scheduling-flow-3.png)

### Admin Dashboard

![Admin dashboard](docs/screenshots/admin-dashboard.png)

### Browser Voice Session

![Voice session](docs/screenshots/voice-session.png)

### Booking Confirmation

![Booking confirmation](docs/screenshots/patient-scheduling-flow-3.png)

---

## Features

- **Conversational intake** — collects patient first name, last name, DOB, phone number, email, and appointment reason through natural chat
- **Semantic provider matching** — routes the patient to the best specialist based on the body part or reason they describe
- **Real-time availability** — surfaces only open appointment times and refreshes options if availability changes mid-conversation
- **Appointment booking** — confirms a selected slot, stores booking state, and supports SMS opt-in
- **Admin dashboard** — lets staff add or remove availability in real time
- **Database-backed scheduling** — availability is designed to persist in PostgreSQL / AWS RDS
- **Double-booking prevention** — protected at both the application and database layers
- **Browser-based voice AI** — patient can jump from chat into a live browser voice session using OpenAI Realtime API
- **Session continuity** — chat state is reused for voice, and returning users can resume by phone number
- **Safety posture** — assistant stays on administrative workflows and avoids medical advice

---

## Tech Stack

| Layer | Technology |
|---|---|
| Backend | Node.js HTTP server |
| Frontend | Vanilla HTML, CSS, JavaScript |
| Conversational AI | OpenAI Responses API |
| Voice AI | OpenAI Realtime API |
| Database | PostgreSQL / AWS RDS |
| SMS | Twilio |
| Email | Resend |
| Hosting | AWS EC2 |
| Reverse Proxy / HTTPS | Nginx + Let's Encrypt |

---

## Project Structure

```text
kyron-medical-oa/
│
├── server.js                        # Main backend server, chat logic, booking flow, voice token endpoint
├── package.json
├── package-lock.json
├── .env.example                     # Environment variable template
├── .gitignore
├── README.md
├── DEPLOYMENT.md                    # EC2 + RDS + HTTPS deployment guide
├── docs/
│   └── screenshots/                 # README screenshots
│
├── data/
│   ├── providers.js                 # Hardcoded provider + office definitions
│   └── db.js                        # PostgreSQL / RDS helper functions
│
├── db/
│   └── schema.sql                   # Availability + appointments schema
│
├── scripts/
│   └── seed-availability.js         # Seeds default provider availability into PostgreSQL
│
├── public/
│   ├── index.html                   # Patient-facing app shell
│   ├── app.js                       # Patient chat client
│   ├── styles.css                   # Main liquid-glass UI styles
│   ├── admin.html                   # Admin dashboard UI
│   ├── admin.js                     # Admin dashboard behavior
│   ├── admin.css                    # Admin dashboard styles
│   ├── voice.html                   # Browser voice session page
│   ├── voice.js                     # OpenAI Realtime WebRTC client
│   └── voice.css                    # Voice page styles
│
└── deploy/
    ├── bootstrap-ec2.sh             # EC2 bootstrap helper
    ├── kyron-medical.service        # systemd service file
    └── nginx-kyron-medical.conf     # Nginx config
```

---

## Demo Providers

The provider definitions are currently hardcoded in [`data/providers.js`](data/providers.js).

| Provider | Specialty | Treats |
|---|---|---|
| Dr. Elena Park | Hand & Wrist | hand, wrist, thumb, finger, forearm, elbow |
| Dr. Marcus Vale | Knee & Lower Leg | knee, leg, shin, calf, ankle, foot, hip |
| Dr. Sofia Rahman | Back & Spine | back, spine, neck, shoulder, sciatica |
| Dr. Avery Chen | Eye & Vision | eye, retina, eyelid, blurred vision, glaucoma |

These provider templates are used for:

- specialty matching
- default slot generation for local fallback mode
- initial availability seeding into PostgreSQL / RDS

---

## How the App Works

### 1. Patient conversation

The patient starts in the web chat and describes what they need. The backend:

1. interprets the message with OpenAI Responses API when configured
2. extracts or updates structured patient intake fields
3. determines the workflow: scheduling, refill, or office information
4. matches the patient to the right provider
5. looks up current availability through a backend availability function
6. offers slots and books the chosen appointment

### 2. Availability lookup

Availability is retrieved server-side, not directly from the frontend.

- In production mode, the server reads available slots from PostgreSQL / AWS RDS
- In fallback mode, the server can still generate demo slots from the provider templates

This is important because:

- admin changes affect patient conversations immediately
- the LLM does not invent schedule data
- booking logic stays deterministic and safe

### 3. Admin dashboard

Staff can visit `/admin.html` to:

- choose a provider
- add a new slot
- mark a slot available
- mark a slot unavailable

Those changes are immediately reflected in patient conversations because the chat flow asks the backend for live availability each time it needs it.

### 4. Voice handoff

The patient can click the voice button in the main app to open a browser-based voice session using OpenAI Realtime API.

The backend creates a Realtime client secret and includes:

- patient context
- appointment state
- booking status
- safety instructions

The voice AI then continues the same conversation in a phone-like format, but inside the browser.

---

## Double-Booking Prevention

Two layers of protection are implemented:

### 1. Application layer

Before booking, the backend explicitly checks whether an appointment already exists for that doctor and slot.

If the slot was taken between the moment it was shown and the moment the patient confirms, the app returns a clean error and refreshes alternatives.

Relevant code:

- [`server.js`](server.js)
- [`data/db.js`](data/db.js)

### 2. Database layer

The `appointments` table has a unique constraint on `(doctor_id, slot)`.

Even if two users somehow race through the same slot at the same time, PostgreSQL rejects the second insert.

Schema:

- [`db/schema.sql`](db/schema.sql)

---

## Non-Happy-Path Scenario Demonstrated

One explicit non-happy-path supported by the app is:

### Slot becomes unavailable after it was offered

Example flow:

1. Patient asks for appointment times
2. AI offers several available slots
3. Staff opens the admin dashboard and marks one of those slots unavailable
4. Patient selects the now-invalid slot
5. AI responds with a clean message that the slot is no longer available and refreshes alternatives

This is the recommended walkthrough scenario for the demo because it proves:

- the admin dashboard is live
- the backend availability lookup is real
- the conversation handles mid-stream state changes gracefully

---

## Local Setup

### 1. Clone the repo

```bash
git clone https://github.com/yourusername/kyron-medical-oa.git
cd kyron-medical-oa
```

### 2. Create your local env file

```bash
cp .env.example .env
```

Then fill in the values you want to use.

Minimum useful values:

```dotenv
OPENAI_API_KEY=sk-...
OPENAI_REALTIME_MODEL=gpt-realtime
OPENAI_REALTIME_VOICE=alloy

DATABASE_URL=postgresql://app_user:password@localhost:5432/kyron_medical

TWILIO_ACCOUNT_SID=ACxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
TWILIO_AUTH_TOKEN=your_auth_token
TWILIO_FROM_NUMBER=+1xxxxxxxxxx
TWILIO_VOICE_FROM_NUMBER=+1xxxxxxxxxx
TWILIO_SMS_TEMPLATE=Kyron Medical: your appointment with {{providerName}} is booked for {{slotLabel}} at {{office}}.
```

Credential notes:

- **Gmail App Password**: Google Account → Security → 2-Step Verification → App Passwords
- **Twilio credentials**: [console.twilio.com](https://console.twilio.com) → dashboard → Account SID / Auth Token / Phone Numbers

Note:

- `GMAIL_ADDRESS` and `GMAIL_APP_PASSWORD` are included in `.env.example` as placeholders for future email options
- the currently implemented email path is Resend-based

### 3. Install dependencies

```bash
npm install
```

### 4. Initialize the database

Apply the schema:

```bash
psql "$DATABASE_URL" -f db/schema.sql
```

Seed default provider availability:

```bash
npm run db:seed
```

### 5. Run locally

```bash
npm start
```

Then open:

- Patient app: [http://127.0.0.1:3000](http://127.0.0.1:3000)
- Admin dashboard: [http://127.0.0.1:3000/admin.html](http://127.0.0.1:3000/admin.html)

### 6. Browser voice session

If `OPENAI_API_KEY` is present, clicking the voice button in the patient app opens a live browser voice session powered by OpenAI Realtime API.

---

## Environment Variables

The project includes [`.env.example`](.env.example).

Main variables:

- `OPENAI_API_KEY`
- `OPENAI_MODEL`
- `OPENAI_REALTIME_MODEL`
- `OPENAI_REALTIME_VOICE`
- `DATABASE_URL`
- `RESEND_API_KEY`
- `RESEND_FROM_EMAIL`
- `TWILIO_ACCOUNT_SID`
- `TWILIO_AUTH_TOKEN`
- `TWILIO_FROM_NUMBER`
- `TWILIO_VOICE_FROM_NUMBER`
- `TWILIO_SMS_TEMPLATE`
- `VOICE_WEBHOOK_URL`

---

## Voice Architecture

### Browser voice path

```text
Patient web chat
    ↓
Clicks voice button
    ↓
/voice.html opens
    ↓
Backend creates OpenAI Realtime client secret with session context
    ↓
Browser WebRTC connection -> OpenAI Realtime API
    ↓
Live voice conversation with the same patient context
```

### Phone call note

This project currently implements **browser-based voice** through OpenAI Realtime API.

For true phone-number calling, the recommended next step is:

- OpenAI Realtime SIP path, or
- telephony provider in front of OpenAI Realtime

The current codebase still includes telephony-oriented hooks for outbound calls, but the main polished path is browser voice.

---

## AWS Deployment

This project is designed to deploy on:

- **AWS EC2** for the app server
- **AWS RDS PostgreSQL** for persistent availability + appointments
- **Nginx** as the reverse proxy
- **Let's Encrypt** for HTTPS
- **systemd** for process supervision

Deployment assets:

- [`DEPLOYMENT.md`](DEPLOYMENT.md)
- [`deploy/bootstrap-ec2.sh`](deploy/bootstrap-ec2.sh)
- [`deploy/kyron-medical.service`](deploy/kyron-medical.service)
- [`deploy/nginx-kyron-medical.conf`](deploy/nginx-kyron-medical.conf)

High-level deployment flow:

1. Launch EC2
2. Attach domain / Elastic IP
3. Provision PostgreSQL on AWS RDS
4. Apply [`db/schema.sql`](db/schema.sql)
5. Seed availability with `npm run db:seed`
6. Configure Nginx + HTTPS
7. Start the app as a systemd service

---

## Suggested Demo Walkthrough

Here is a strong end-to-end walkthrough for presentation:

1. Open the patient app and ask to schedule an appointment for a knee issue
2. Let the AI collect patient intake and offer live available slots
3. Open the admin dashboard in another tab
4. Mark one of the offered slots unavailable
5. Back in the patient app, choose that slot
6. Show the AI gracefully detecting that the slot is gone and offering new times
7. Add a new slot in the admin dashboard
8. Ask again for availability and show the new slot appearing immediately
9. Confirm the appointment
10. Show SMS confirmation logic
11. Click the voice button and continue in browser voice with the same context

---

## Safety Posture

The assistant is designed for administrative support only.

It should not:

- diagnose conditions
- provide treatment recommendations
- interpret symptoms clinically
- claim medical certainty
- replace a licensed clinician

If the patient describes an emergency, the assistant should direct them to:

- call `911`, or
- seek immediate human clinical support

---

## Current Limitations

- Gmail credentials are templated, but Gmail sending is not currently the active email implementation
- The polished voice path is browser-based OpenAI Realtime, not full SIP phone calling yet
- Authentication for the admin dashboard is not yet implemented
- The fallback mode can still run without PostgreSQL, but the real-time admin scheduling story depends on `DATABASE_URL`

---

## License / Notes

This repository is intended as an assessment / demo project for Kyron Medical-style patient operations workflows.
