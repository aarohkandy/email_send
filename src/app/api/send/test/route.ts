import { NextResponse } from "next/server";

import { buildFromAddress, classifySmtpError, verifyDraft } from "@/lib/server/mailer";
import { isSupabaseConfigured } from "@/lib/supabase/env";
import { createClient } from "@/lib/supabase/server";
import type { GmailDraft, SendTestResponse } from "@/types/campaign";

export const runtime = "nodejs";

type RequestBody = {
  draft?: GmailDraft;
  testRecipient?: string;
};

function json(body: SendTestResponse, status = 200) {
  return NextResponse.json(body, { status });
}

export async function POST(request: Request) {
  let body: RequestBody;

  try {
    body = (await request.json()) as RequestBody;
  } catch {
    return json({ ok: false, fatal: false, message: "Bad request" }, 400);
  }

  if (!body.draft || !body.testRecipient?.trim()) {
    return json({ ok: false, fatal: false, message: "Missing test data" }, 400);
  }

  if (isSupabaseConfigured()) {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();

    if (!user?.email) {
      return json({ ok: false, fatal: true, message: "Sign in again" }, 401);
    }

    if (body.draft.gmailEmail.trim().toLowerCase() !== user.email.trim().toLowerCase()) {
      return json({ ok: false, fatal: true, message: "Wrong Google account" }, 403);
    }
  }

  try {
    const transport = await verifyDraft(body.draft);
    await transport.sendMail({
      from: buildFromAddress(body.draft.fromName, body.draft.gmailEmail),
      to: body.testRecipient.trim(),
      replyTo: body.draft.replyTo.trim() || undefined,
      subject: "Relay test",
      text: "Relay test email.",
    });

    return json({
      ok: true,
      fatal: false,
      message: `Test sent to ${body.testRecipient.trim()}`,
    });
  } catch (error) {
    const classified = classifySmtpError(error);
    return json(
      {
        ok: false,
        fatal: classified.fatal,
        message: classified.message,
      },
      classified.fatal ? 500 : 400,
    );
  }
}
