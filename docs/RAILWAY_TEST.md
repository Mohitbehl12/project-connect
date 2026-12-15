# Test server on Railway

Use this while Render is unavailable, to test Twofold on a temporary server. It is a **test** setup: it
shows sign-up codes on screen, uses pretend payments and has sample people. It is not for real members.

Railway reads `railway.json` for the build and start commands and the health check.

## Steps

1. Sign up at https://railway.com with **Sign in with GitHub**. New accounts get a one-time trial credit.
2. **New Project → Deploy from GitHub repo →** `Mohitbehl12/project-connect`.
3. In the service, open **Settings → Networking → Generate Domain**.
4. **Add a volume:** right-click the service (or use the command palette) → **Attach volume**, mount path `/var/data`.
   This keeps the database and photos when the server restarts.
5. Open **Variables → Raw Editor** and paste the block below. Replace the two admin lines with your own
   email and a password you choose. Railway fills in `secret(...)` with random values.

```
AUTH_SECRET="${{secret(64)}}"
CRON_SECRET="${{secret(40)}}"
ALLOW_DERIVED_FIELD_KEY="true"
DATA_DIR="/var/data"
APP_URL="https://${{RAILWAY_PUBLIC_DOMAIN}}"
BILLING_PROVIDER="mock"
ENABLE_MOCK_PAYMENTS="true"
DEV_SHOW_OTP="true"
SEED_SAMPLE_USERS="true"
SEED_ADMIN_EMAIL="you@example.com"
SEED_ADMIN_PASSWORD="choose-a-strong-password"
```

6. Click **Deploy**. The first build takes about 5 minutes. Then open the generated domain:
   the website is at `/`, the phone app at `/app/` and admin at `/admin`.

## Test settings to remove before real members join

- `DEV_SHOW_OTP` shows the sign-up code on screen instead of sending an SMS.
- `ENABLE_MOCK_PAYMENTS` and `BILLING_PROVIDER="mock"` mean no real money moves.
- `ALLOW_DERIVED_FIELD_KEY` derives the encryption key from `AUTH_SECRET`. Production needs real `FIELD_KEYS`
  (see `.env.example`).
- `SEED_SAMPLE_USERS` adds sample people so the For you feed isn't empty.
