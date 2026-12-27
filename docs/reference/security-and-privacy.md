# Security and privacy

This page lists how Twiggy protects accounts, tokens and data, and what leaves the server.

## In this article

- [Sessions and passwords](#sessions-and-passwords)
- [API tokens](#api-tokens)
- [Sign-up checks](#sign-up-checks)
- [Bot check](#bot-check)
- [HTTP hardening](#http-hardening)
- [Per-user isolation](#per-user-isolation)
- [Logging](#logging)
- [Privacy](#privacy)

## Sessions and passwords

- A session id is random. Only its SHA-256 hash is stored.
- A session lasts `SESSION_TTL_DAYS` (default 30). Each device gets its own session. A login never replaces another device's session.
- The cookie is `twiggy_session`: `HttpOnly`, `SameSite=Lax`, and `Secure` in production. The cleared cookie has the same attributes.
- Passwords use Argon2id with the library defaults.
- Changing the password signs out every other device and keeps this one. Log out everywhere deletes all web sessions and keeps API tokens.
- A session request that changes data must come from the Twiggy site: `sec-fetch-site` must be same-origin (or none), and an `Origin` header, if present, must match the host.

## API tokens

- A token is `twg_` plus 32 random bytes in base64url. Only its SHA-256 hash is stored. The raw token is shown once.
- The server checks the token's shape first, so a malformed token never reaches the database.
- A good check is cached per instance for `TOKEN_CACHE_TTL_SECONDS` (default 60). A revoke works at once on the instance that handles it, and within that time on the others.
- Only a web session can create, list or revoke tokens. A token cannot.
- The user id reaches a tool only through the token, never through tool arguments.

## Sign-up checks

In order:

1. **Length and syntax.** Message: "Enter a valid email address, like name@example.com."
2. **Throwaway inboxes.** A domain on the bundled list is refused: "Use an email address you keep. Temporary inboxes are not allowed."
3. **Mail server.** The server asks DNS for MX records, then A and AAAA records. A domain with none is refused: "We could not find a mail server for <domain>. Check the spelling." A timeout (`EMAIL_DNS_TIMEOUT_MS`) or a DNS error lets the sign-up through and is not cached.

A domain close to a big provider (for example `gmial.com`) gets a "Did you mean name@gmail.com?" hint. Login never says whether an account exists.

Sign-up keeps its "already registered" message, because the free setup cannot send a neutral email. The per-email limit caps guessing at one address.

## Bot check

`POST /api/auth/signup` and `POST /api/auth/login` ask Vercel BotID (Basic level, free on the Hobby plan) first, before any rate limit. A bot gets 403 `BOT_DETECTED`: "We could not confirm you are a person. Reload the page and try again."

- No other route is checked: never `/mcp`, `/api/eval/token`, `/api/health` or cron.
- `BOT_CHECK=auto` turns the check on only on Vercel. Local and Docker runs never load BotID.
- If BotID itself fails, the request goes through (rate limits still apply) and one warning is logged: `bot check failed, letting the request through`.

## HTTP hardening

- **Per-IP limits.** On Vercel the server uses the last entry of `x-vercel-forwarded-for`. Elsewhere, with `TRUST_PROXY=1`, it uses `x-real-ip`, else the last entry of `x-forwarded-for`. With `TRUST_PROXY=0`, every caller shares one bucket, which a spoofed header cannot escape.
- **Body size.** A body over 1 MiB is refused with 413. `/mcp` refuses a declared `Content-Length` over 1 MiB before the token check. A chunked body is counted after the token check. The server never reads a body for a caller without a token.
- **Headers on every path.** `Strict-Transport-Security: max-age=63072000; includeSubDomains`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, and a `Permissions-Policy` that allows the microphone and location only for this site.
- **Content-Security-Policy.** `frame-ancestors 'none'; object-src 'none'; base-uri 'self'`. It has no `script-src`, because Next.js injects inline scripts and a safe script rule needs per-request nonces, which are not built.
- **CORS.** Only `/mcp` sends CORS headers. See [MCP tools](mcp-tools.md#transport-details).
- **Admin and cron.** Both use a secret of at least 16 characters, compared in constant time.

## Per-user isolation

Every per-user query takes the user id from the session or token, never from the request. A test checks that one user cannot read another's cart, orders or confirmations over REST or MCP. Another user's confirmation id gets the same answer as an unknown id.

## Logging

- `tool_calls.args` stores the raw tool arguments. No current tool takes a token, password, email or address as input.
- The bearer token is never logged. The row holds the user id and the token's id.
- Coordinates and the address line are never logged.
- A future tool with a sensitive argument would need redaction first.

## Privacy

- **GPS and pasted coordinates** go to Twiggy only. They are stored as coordinates rounded to 5 decimals, plus the res-8 H3 cell (about 0.9 km across: a neighbourhood, not a house).
- **Place search** sends the typed text, the city's bounding box and a generic user agent to Photon (OpenStreetMap data) through the server, one request per submit. Nothing else leaves.
- **Weather** comes from Open-Meteo (free, no key): one request per city.
- **The address line** shows in the app and in REST and MCP output. It is not in Genie's prompt, and it is removed from tool results before they reach the model. The picked place name is in the prompt as the "Delivers to" label, cleaned and cut at 80 characters.
- **Analytics.** Vercel Web Analytics loads only on Vercel. Before an event is sent, the query string and hash are removed, and path parts that look like ids (`ord_...`, UUIDs, digits) become `[id]`.
- **Test accounts.** Test users from `/api/eval/token` are deleted by the daily cleanup after `RETENTION_EVAL_USERS_DAYS` (default 14).

## Next steps

- [Safety rules](../concepts/safety-rules.md)
- [Limits and errors](limits-and-errors.md)
- [Configuration](configuration.md)
