# Login and sign-up plan

Owner: login session. Date: 2026-12-22. Goal: one simple screen, free, safe.

## 1. The page

One screen at `/login` for new and returning users. `/signup` stays as a second screen with the same look.

Steps:
1. "Continue with Google" button (hidden until Google is configured).
2. A line: "or use email".
3. Email and password. Link below: "New here? Create an account".

Sign-up asks only for name (optional), email and password. Nothing about diet, allergies, budget or location. Those live on `/profile`.

States:
- Loading: button shows "Logging in..." and is disabled.
- Wrong login: "Wrong email or password." (same text for every cause).
- Rate limited (HTTP 429): "Too many attempts. Try again in a few minutes." Show the wait from `Retry-After`.
- Email taken at sign-up: "An account with this email already exists. Log in instead."

Where users land:
- New user (email or Google): `/profile?welcome=1`.
- Returning user, `food_set` true: `/chat`.
- Returning user, `food_set` false: `/profile?welcome=1`.

## 2. Free login types

| Type | Cost | Needs |
|---|---|---|
| Google | $0 | Google Cloud project, OAuth client. No new library. |
| Email + password | $0 | Already built (Argon2id). |
| Passkeys | $0 | New dependency (for example a WebAuthn library), a credentials table, a recovery path. |
| Magic link or email code | $0 to send, but blocked for us | A mail sender and a domain we own. Resend free: 100 emails a day, 3,000 a month, sent only from a verified domain. We have only twig-brown.vercel.app, where we cannot add DNS records. |
| Phone OTP | Paid | Twilio Verify: $0.05 per successful verification plus SMS fee (US page; India rate not found). |
| Apple | $99 a year | Apple Developer Program. |

Recommendation now: Google plus email and password. Both are $0 and need no new library.

Passkeys make sense later, after the first real users, as an add-on to an existing account. Do not make them the only method.

## 3. One session per device

Each device and browser gets its own session. Login creates a new row. It never replaces another device.

- Lasts 30 days (`SESSION_TTL_DAYS=30`). Cookie `twiggy_session`: HttpOnly, SameSite=Lax, Secure in production.
- "Log out" deletes this device's session.
- "Log out of all devices" (`/api/auth/logout-all`, 10/hour per user) deletes all sessions.
- Changing the password signs out every other device and keeps this one.
- New device: sign in again. Nothing is carried over. Do not use fingerprinting to link devices.

## 4. Security, spam and DDoS

Already in place (from `src/server/config.ts`):

| Limit | Value |
|---|---|
| Sign-up per IP | 10 per minute |
| Sign-up per email | 5 per hour |
| Login per IP | 30 per minute |
| Login per email (with IP) | 10 per 10 minutes |
| Login per email (any IP) | 50 per 10 minutes (5x) |
| Password change per user | 5 per hour |
| Log out everywhere per user | 10 per hour |

Add at $0:
- **Vercel BotID, Basic level** (owner's choice, 2026-12-22): invisible, no puzzle, no extra account, free on Hobby. Wired in M1 on `POST /api/auth/signup` and `POST /api/auth/login` only, and enforced only on Vercel. Never on `/mcp`, `/api/eval/token`, health or cron: graders and AI assistants call those from scripts. Deep Analysis is Pro-only ($1 per 1,000 `checkBotId()` calls): never turn it on. If Basic lets bots through, add Cloudflare Turnstile (free: unlimited checks, 20 widgets) on sign-up.
- **Honeypot**: a hidden field named like `website`. Real users leave it empty. If filled, return the normal success look, create nothing.
- **Breached-password check** (optional): Have I Been Pwned range API. Send only the first 5 characters of the SHA-1. Free, no key, no rate limit. Send `Add-Padding: true`. If the call fails or takes over 1.5 seconds, allow the password. Reject only on sign-up and password change.
- **New accounts per network**: keep the existing 10 per minute and add 20 per IP per hour. Keep it loose: Indian mobile networks put many people behind one IP (carrier-grade NAT), so a tight IP limit blocks real users. Turnstile does the bot filtering.
- **Vercel Hobby**: DDoS mitigation for L3, L4 and L7 is automatic on all plans, and blocked traffic is not billed. Free: IP blocking (10 entries), custom rules (3 per project), Attack Mode. WAF rate limiting: Vercel's usage and pricing page lists 1 rule per project on Hobby (window 10 seconds to 10 minutes, counted by IP), but another Vercel page calls it a paid feature, so confirm in the dashboard first. Use that one rule on `POST /api/auth/*` at 60 per minute per IP as an outer fence. Keep 2 custom rules free. The AI Bots managed rule is on in Log mode: keep "AI assistants" on Log, never Deny, or Claude and ChatGPT cannot call our MCP server.

Do not:
- **Fingerprint devices.** It is invasive, easy to fake, and not needed.
- **Put a CAPTCHA on every login.** It hurts real users and the rate limits already stop guessing.

## 5. Google sign-in design

- OpenID Connect authorization-code flow with PKCE (S256), `state` and `nonce`. No new library: `fetch` and `crypto` are enough.
- Scopes: `openid email profile`.
- Routes: `GET /api/auth/google/start` and `GET /api/auth/google/callback`. Store `state`, `nonce` and the PKCE verifier in a short-lived (10 minutes) HttpOnly cookie.
- Check the ID token: `iss` is `https://accounts.google.com` or `accounts.google.com`, `aud` is our client id, `exp` not passed, `nonce` matches (compare it yourself), `email_verified` is true. The token comes straight from Google's token endpoint over HTTPS, sent with our client secret, so Google's OpenID Connect guide says the signature check can be skipped. Never accept an ID token from the browser.
- Match users by `sub`, never by email alone.
- If no `google_sub` match but the email matches an existing account: link only if `email_verified` is true. Otherwise refuse.
- New Google user: create directly, no extra form, then `/profile?welcome=1`.
- Schema: `users.google_sub` (text, unique, nullable) and `users.avatar_url`. Google-only users have no password hash.
- Off until `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` are set. The button stays hidden.
- Redirect URIs:
  - `https://twig-brown.vercel.app/api/auth/google/callback`
  - `http://localhost:3300/api/auth/google/callback`

Owner's one-time steps in Google Cloud Console (Google Auth Platform):
1. Create or pick a project.
2. Branding: set app name and support email.
3. Audience: choose External, then Publish app (status "In production"). In Testing, only listed test users can sign in. With only `openid`, `email` and `profile`, Google needs no app review.
4. Clients: Create client, type Web application. Add the two redirect URIs.
5. Copy the client id and secret. The secret is shown once.
6. Put both in Vercel env vars and `.env.local`.

## 6. Who owns what

- Login session: `src/app/login`, `src/app/signup`, `src/components/auth-shell.tsx`, the Google routes. The BotID calls in the sign-up and login routes come from M1: keep them.
- M1 session: profile page, location, profile backend.
- Login session starts from the latest `origin/main` after the M1 push (by then sign-up asks only name, email and password and goes to `/profile?welcome=1`), never force-pushes, commits only as the configured git identity.

## 7. Open decisions for the owner

1. **Age.** An "I'm 18 or older" checkbox, or accounts from age 12? India's DPDP Act 2023 treats anyone under 18 as a child and requires verifiable parental consent. Recommend the checkbox. (Section 2(f) defines a child as under 18; Section 9 covers processing children's data.)
2. **Bot check.** Decided 2026-12-22: Vercel BotID Basic, wired in M1. Keep its calls when you redesign the pages.
3. **Passkeys.** Now or later? Recommend later.

## Sources

- Vercel BotID: https://vercel.com/docs/botid
- Vercel pricing: https://vercel.com/pricing
- Turnstile plans: https://developers.cloudflare.com/turnstile/plans/
- Turnstile server-side validation: https://developers.cloudflare.com/turnstile/get-started/server-side-validation/
- Vercel DDoS Mitigation: https://vercel.com/docs/vercel-firewall/ddos-mitigation
- Vercel WAF Custom Rules: https://vercel.com/docs/vercel-firewall/vercel-waf/custom-rules
- Vercel WAF Usage and Pricing: https://vercel.com/docs/vercel-firewall/vercel-waf/usage-and-pricing
- Vercel WAF Rate Limiting: https://vercel.com/docs/vercel-firewall/vercel-waf/rate-limiting
- Have I Been Pwned API v3: https://haveibeenpwned.com/API/v3
- Google OpenID Connect: https://developers.google.com/identity/openid-connect/openid-connect
- Google OAuth 2.0 for web server apps: https://developers.google.com/identity/protocols/oauth2/web-server
- Google Auth Platform help: https://support.google.com/cloud/answer/15549257
- Apple Developer Program, what's included: https://developer.apple.com/programs/whats-included/
- Resend pricing: https://resend.com/pricing
- Resend domains: https://resend.com/docs/dashboard/domains/introduction
- Twilio Verify pricing: https://twilio.com/en-us/verify/pricing
- PRS India, DPDP Bill 2023: https://prsindia.org/billtrack/digital-personal-data-protection-bill-2023
