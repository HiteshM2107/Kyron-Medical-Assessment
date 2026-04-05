# EC2 Deployment Guide

This app is designed to be hosted on a single AWS EC2 instance behind Nginx with HTTPS terminated at the instance.

## Recommended architecture

- AWS EC2 Ubuntu instance
- Elastic IP attached to the instance
- Nginx listening on ports `80` and `443`
- Node app listening on `127.0.0.1:3000`
- Let's Encrypt certificate for HTTPS
- systemd service to keep the Node app running
- AWS RDS PostgreSQL for persistent availability storage

## 1. Provision EC2

Recommended for an MVP:

- Instance type: `t3.small` or `t3.medium`
- OS: Ubuntu LTS
- Storage: 20+ GB gp3

Security group inbound rules:

- `22` from your office IP only
- `80` from `0.0.0.0/0`
- `443` from `0.0.0.0/0`

Attach an Elastic IP and point your domain's `A` record to it.

Optional helper:

```bash
bash deploy/bootstrap-ec2.sh
```

## 2. Install runtime packages

```bash
sudo apt update
sudo apt install -y nginx certbot python3-certbot-nginx
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
sudo apt install -y nodejs
```

## 3. Copy app to the server

Suggested target:

```bash
/var/www/kyron-medical-oa
```

Example:

```bash
sudo mkdir -p /var/www/kyron-medical-oa
sudo chown -R $USER:$USER /var/www/kyron-medical-oa
```

Then copy the project there and run:

```bash
cd /var/www/kyron-medical-oa
npm start
```

## 4. Configure environment

Create a production env file:

```bash
sudo mkdir -p /etc/kyron-medical
sudo nano /etc/kyron-medical/kyron-medical.env
```

Example:

```bash
PORT=3000
HOST=127.0.0.1
DATABASE_URL=postgresql://app_user:password@your-rds-endpoint:5432/kyron_medical
OPENAI_API_KEY=replace_me
OPENAI_MODEL=gpt-4.1-mini
RESEND_API_KEY=replace_me
RESEND_FROM_EMAIL=appointments@yourdomain.com
TWILIO_ACCOUNT_SID=replace_me
TWILIO_AUTH_TOKEN=replace_me
TWILIO_FROM_NUMBER=replace_me
TWILIO_VOICE_FROM_NUMBER=replace_me
VOICE_WEBHOOK_URL=https://your-domain.com/api/voice/twiml
```

## 5. Configure AWS RDS PostgreSQL

Use a PostgreSQL RDS instance for persistent provider availability.

Recommended MVP shape:

- Engine: PostgreSQL
- Public access: no
- Connect from the EC2 instance security group only
- Small instance class for the demo

Apply the schema:

```bash
psql "$DATABASE_URL" -f db/schema.sql
```

Seed the default availability from the hardcoded provider templates:

```bash
npm run db:seed
```

## 6. Install the systemd service

Copy [deploy/kyron-medical.service](/Users/hiteshmalhotra/Desktop/Kyron%20Medical%20OA/deploy/kyron-medical.service) to:

```bash
/etc/systemd/system/kyron-medical.service
```

Then:

```bash
sudo systemctl daemon-reload
sudo systemctl enable kyron-medical
sudo systemctl start kyron-medical
sudo systemctl status kyron-medical
```

## 7. Configure Nginx

Copy [deploy/nginx-kyron-medical.conf](/Users/hiteshmalhotra/Desktop/Kyron%20Medical%20OA/deploy/nginx-kyron-medical.conf) to:

```bash
/etc/nginx/sites-available/kyron-medical
```

Enable it:

```bash
sudo ln -s /etc/nginx/sites-available/kyron-medical /etc/nginx/sites-enabled/kyron-medical
sudo nginx -t
sudo systemctl reload nginx
```

## 8. Enable HTTPS

After DNS is pointed to the EC2 Elastic IP:

```bash
sudo certbot --nginx -d your-domain.com -d www.your-domain.com
```

Then test renewal:

```bash
sudo certbot renew --dry-run
```

## 9. Recommended voice stack

Do not build the full voice stack from scratch for the deadline.

Recommended fast path:

- Web and phone voice: Bland or Vapi
- Telephony: Twilio or the vendor's native telephony
- Context source: this app's session summary API

For the current codebase, the cleanest production integration is:

1. Keep this Node app as the source of truth for patient state and scheduling.
2. Pass the current session summary into the voice provider as dynamic variables.
3. Let the voice provider handle ASR, TTS, turn-taking, interruptions, and phone orchestration.
4. Use provider webhooks/tools to call back into this app for availability and booking actions.

## 10. Recommended model choice

Fastest low-risk production choice:

- Primary chat model: OpenAI `gpt-4.1-mini`
- Upgrade option for harder reasoning: OpenAI `gpt-5.4-mini`
- Voice stack: external provider such as Bland or Vapi, not custom audio infrastructure

Why:

- This app already uses the OpenAI Responses API path.
- `gpt-4.1-mini` is fast and inexpensive for structured patient operations.
- `gpt-5.4-mini` is a better upgrade if you want stronger instruction following and tool use.

## 11. Demo walkthrough

Recommended demo sequence:

1. Start a patient scheduling conversation in the main app and let the AI offer live slots.
2. Open `/admin.html` in a second tab.
3. Mark one of the just-offered slots unavailable.
4. Return to the patient chat and select that now-invalid slot.
5. The AI should say that the time is no longer available and refresh the latest alternatives.
6. Add a new slot in the admin dashboard.
7. Ask the AI again for availability. The new slot should now appear mid-conversation.

This satisfies the required non-happy-path scenario:

- unavailable slot after it was previously offered to the patient

## 12. Hardening checklist

- Restrict SSH to known IPs
- Store secrets outside the repo
- Enable automatic security updates
- Put the app behind HTTPS only
- Add structured request logging
- Add monitoring for Nginx and the systemd service
- Add rate limiting at Nginx for public chat endpoints
