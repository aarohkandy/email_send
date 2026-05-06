# Supabase

## App setup

Add to `.env.local`:

```env
NEXT_PUBLIC_SUPABASE_URL=
NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=
```

Enable Google auth in Supabase, then add:

- `http://localhost:2001` as an allowed origin
- `http://localhost:2001/auth/callback` as a redirect URL

Run [schema.sql](/C:/Users/arvin/Downloads/email_things/supabase/schema.sql) in the SQL editor.

## MCP

The Codex MCP config currently has:

- cloud: `https://mcp.supabase.com/mcp?read_only=true`
- local: `http://127.0.0.1:54321/mcp`

The cloud MCP server still needs auth approval in Codex before I can use it here.

If you want the local MCP server:

1. Install the Supabase CLI
2. Run `supabase start`
3. Restart Codex and open a new thread
