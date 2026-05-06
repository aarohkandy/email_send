import { NextResponse } from "next/server";

import { FREE_EMAIL_LIMIT_PER_PROJECT, toRecipientView } from "@/lib/mail-merge";
import { classifySmtpError, sendRecipientEmail } from "@/lib/server/mailer";
import { isSupabaseConfigured } from "@/lib/supabase/env";
import { createClient } from "@/lib/supabase/server";
import type {
  GmailDraft,
  ProjectRecord,
  RecipientRecord,
  RecipientView,
  SendStepResponse,
} from "@/types/campaign";

export const runtime = "nodejs";

type RequestBody = {
  projectId?: string;
  recipientId?: string;
  draft?: GmailDraft;
  project?: ProjectRecord;
  recipient?: RecipientView;
};

function json(body: SendStepResponse, status = 200) {
  return NextResponse.json(body, { status });
}

export async function POST(request: Request) {
  let body: RequestBody;

  try {
    body = (await request.json()) as RequestBody;
  } catch {
    return json(
      {
        ok: false,
        fatal: false,
        recipientId: "unknown",
        message: "Bad request",
      },
      400,
    );
  }

  if (!body.recipientId || !body.draft) {
    return json(
      {
        ok: false,
        fatal: false,
        recipientId: body.recipientId ?? "unknown",
        message: "Missing send data",
      },
      400,
    );
  }

  if (!isSupabaseConfigured()) {
    if (!body.project || !body.recipient) {
      return json(
        {
          ok: false,
          fatal: false,
          recipientId: body.recipientId,
          message: "Missing local data",
        },
        400,
      );
    }

    try {
      const result = await sendRecipientEmail({
        draft: body.draft,
        project: body.project,
        recipient: body.recipient,
      });

      if (!result.ok) {
        return json(
          {
            ok: false,
            fatal: result.fatal,
            recipientId: body.recipient.id,
            message: result.message,
          },
          result.fatal ? 500 : 400,
        );
      }

      return json({
        ok: true,
        fatal: false,
        recipientId: body.recipient.id,
        message: `Sent ${body.recipient.email}`,
        messageId: result.messageId,
        sentAt: new Date().toISOString(),
      });
    } catch (error) {
      const classified = classifySmtpError(error);
      return json(
        {
          ok: false,
          fatal: classified.fatal,
          recipientId: body.recipient.id,
          message: classified.message,
        },
        classified.fatal ? 500 : 400,
      );
    }
  }

  if (!body.projectId) {
    return json(
      {
        ok: false,
        fatal: false,
        recipientId: body.recipientId,
        message: "Missing project",
      },
      400,
    );
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user?.email) {
    return json(
      {
        ok: false,
        fatal: true,
        recipientId: "unknown",
        message: "Sign in again",
      },
      401,
    );
  }

  if (body.draft.gmailEmail.trim().toLowerCase() !== user.email.trim().toLowerCase()) {
    return json(
      {
        ok: false,
        fatal: true,
        recipientId: body.recipientId,
        message: "Wrong Google account",
      },
      403,
    );
  }

  const { data: profileData, error: profileError } = await supabase
    .from("profiles")
    .select("plan")
    .eq("id", user.id)
    .single();
  const profile = profileData as { plan: "free" | "payg" } | null;

  if (profileError || !profile) {
    return json(
      {
        ok: false,
        fatal: true,
        recipientId: body.recipientId,
        message: "Profile missing",
      },
      500,
    );
  }

  const { data: projectData, error: projectError } = await supabase
    .from("projects")
    .select("*")
    .eq("id", body.projectId)
    .eq("user_id", user.id)
    .single();
  const project = projectData as ProjectRecord | null;

  if (projectError || !project) {
    return json(
      {
        ok: false,
        fatal: true,
        recipientId: body.recipientId,
        message: "Project not found",
      },
      404,
    );
  }

  const { data: recipientData, error: recipientError } = await supabase
    .from("project_recipients")
    .select("*")
    .eq("id", body.recipientId)
    .eq("project_id", project.id)
    .single();
  const recipientRow = recipientData as RecipientRecord | null;

  if (recipientError || !recipientRow) {
    return json(
      {
        ok: false,
        fatal: true,
        recipientId: body.recipientId,
        message: "Row not found",
      },
      404,
    );
  }

  if (profile.plan === "free") {
    const { count, error: countError } = await supabase
      .from("project_recipients")
      .select("*", { count: "exact", head: true })
      .eq("project_id", project.id)
      .eq("status", "sent");

    if (countError) {
      return json(
        {
          ok: false,
          fatal: true,
          recipientId: body.recipientId,
          message: "Count failed",
        },
        500,
      );
    }

    if ((count ?? 0) >= FREE_EMAIL_LIMIT_PER_PROJECT) {
      return json(
        {
          ok: false,
          fatal: true,
          recipientId: body.recipientId,
          message: "Limit reached",
        },
        403,
      );
    }
  }

  await supabase
    .from("project_recipients")
    .update({
      status: "sending",
      error: null,
    })
    .eq("id", recipientRow.id);

  const recipient = toRecipientView(recipientRow, project.columns);

  try {
    const result = await sendRecipientEmail({
      draft: body.draft,
      project,
      recipient,
    });

    if (!result.ok) {
      await supabase
        .from("project_recipients")
        .update({
          status: "failed",
          error: result.message,
          message_id: null,
        })
        .eq("id", recipient.id);

      return json(
        {
          ok: false,
          fatal: result.fatal,
          recipientId: recipient.id,
          message: result.message,
        },
        result.fatal ? 500 : 400,
      );
    }

    const sentAt = new Date().toISOString();

    await supabase
      .from("project_recipients")
      .update({
        status: "sent",
        error: null,
        message_id: result.messageId,
        sent_at: sentAt,
      })
      .eq("id", recipient.id);

    return json({
      ok: true,
      fatal: false,
      recipientId: recipient.id,
      message: `Sent ${recipient.email}`,
      messageId: result.messageId,
      sentAt,
    });
  } catch (error) {
    const classified = classifySmtpError(error);

    await supabase
      .from("project_recipients")
      .update({
        status: "failed",
        error: classified.message,
        message_id: null,
      })
      .eq("id", recipient.id);

    return json(
      {
        ok: false,
        fatal: classified.fatal,
        recipientId: recipient.id,
        message: classified.message,
      },
      classified.fatal ? 500 : 400,
    );
  }
}
