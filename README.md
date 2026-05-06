# Relay

Google sign-in, per-user projects, and Gmail app-password sending.

## Local

```bash
copy .env.example .env.local
npm install
npm run dev
```

Open [http://localhost:2001](http://localhost:2001).

## Supabase

Set:

```env
NEXT_PUBLIC_SUPABASE_URL=
NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=
```

Then:

1. Enable Google auth in Supabase.
2. Add `http://localhost:2001` as an allowed origin.
3. Add `http://localhost:2001/auth/callback` as a redirect URL.
4. Run [supabase/schema.sql](/C:/Users/arvin/Downloads/email_things/supabase/schema.sql).

## Notes

- Each user signs in with Google.
- Each user only sees their own projects and rows.
- Sending uses that user's Gmail address plus an app password entered at send time.
- Free plan is `3 projects` and `50 emails per project`.
