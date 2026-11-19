# Avela — Room to grow

Avela is the second version of DropGuard. It keeps the original trained model and university research evidence, with a warm cream/olive interface, charcoal/sage dark mode, a book-and-leaf logo and private accounts.

## Run the local project

Run `python3 server.py`, open http://127.0.0.1:8000, then create an account. No third-party packages are needed for the application. Python 3.10+ is required; optional retraining needs Python 3.11+.

Local passwords use salted PBKDF2-HMAC-SHA256 with 600,000 iterations. Random session tokens expire after seven days; only token hashes are stored. Cookies are HttpOnly and SameSite=Strict. Secure is intentionally omitted for the loopback HTTP installation, which must not be exposed as a public service. Login attempts are limited per IP/email. Email verification and password reset are not implemented.

Back up `data/dropguard.sqlite3` with the server stopped. It contains accounts and private assessments. Do not commit it or include it with a university submission.

## Hosted version

The hosted app uses the Sites ChatGPT identity integration. A verified signed-in visitor creates an Avela profile; the server keys all records by that visitor's stable identity. User IDs in request bodies are never accepted as ownership claims. Hosted passwords are managed by ChatGPT, not Avela. Existing site access permissions remain in force.

The frontend is shared with the local app. `app/api/[...path]/route.ts` handles hosted requests, `lib/account-store.ts` scopes D1 access to each account, and `lib/prediction.js` runs the exported model. `db/schema.ts` and `drizzle/` define the schema. There are no demo users or default credentials in production.

For hosted development: install Node.js 22.13+, run `npm ci`, `node scripts/sync-web.mjs`, then `npm run dev`. Apply the generated D1 migration to the local database when testing authenticated database requests. The hosted deployment applies its schema migration before publication. Build with `node scripts/sync-web.mjs` followed by `npm run build` using the supplied Sites configuration. On a different host, adapt trusted identity and bindings explicitly; never trust browser-supplied identity headers on a public server.

## Existing data

Old browser records are left untouched. On the same browser/origin, My account offers an explicit copy into the signed-in account. Predictions are recalculated; notes and follow-up status are copied. Duplicate student IDs are skipped. The original browser records remain.

Old local records stay in the original `records` table. After creating an account, stop the server, back up the database, and run `python3 tools/import_legacy.py --email your-account@example.com`. This assigns copies to that account without deleting originals. It skips duplicate student IDs. Hosted and local databases do not automatically sync.

## Verification

- `python3 -m unittest discover -s tests -v`: six tests covering prediction validation, split integrity, local accounts, isolation, CRUD, persistence and origin checks.
- `node tests/check_browser_inference.cjs`: JavaScript/Python inference parity on all ten held-out examples and CSV parsing.
- `node tests/check_accounts.mjs`: real local D1 tests for account isolation, duplicates, follow-ups and deletion (requires installed Node dependencies).
- `npx tsc --noEmit`: hosted TypeScript check.

## Submission notes

The full source, original CSV, splits, training script, evaluation evidence and report are included. The dataset substitution still needs faculty approval. Avela is a research demonstration, not a validated institutional decision system. The interface suggests supportive conversations; scores must not decide student eligibility or discipline. Explain the code and disclose AI assistance according to your university's rules.
