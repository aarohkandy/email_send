import { redirect } from "next/navigation";

import { buildProjectSummary, toRecipientView } from "@/lib/mail-merge";
import { createClient } from "@/lib/supabase/server";
import type { ProjectSummary, ProjectWorkspaceData } from "@/types/campaign";

export async function requireUser() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    redirect("/signin");
  }

  return {
    supabase,
    user,
  };
}

export async function ensureProfile() {
  const { supabase, user } = await requireUser();

  const { data, error } = await supabase
    .from("profiles")
    .upsert({ id: user.id }, { onConflict: "id" })
    .select()
    .single();

  if (error || !data) {
    throw new Error("Profile load failed.");
  }

  return {
    supabase,
    user,
    profile: data,
  };
}

export async function fetchProjectSummaries() {
  const { supabase, user, profile } = await ensureProfile();

  const { data: projects, error: projectError } = await supabase
    .from("projects")
    .select("*")
    .eq("user_id", user.id)
    .order("updated_at", { ascending: false });

  if (projectError) {
    throw new Error(projectError.message);
  }

  if (!projects || projects.length === 0) {
    return {
      profile,
      user,
      summaries: [] as ProjectSummary[],
    };
  }

  const projectIds = projects.map((project) => project.id);
  const { data: recipients, error: recipientError } = await supabase
    .from("project_recipients")
    .select("*")
    .in("project_id", projectIds);

  if (recipientError) {
    throw new Error(recipientError.message);
  }

  const grouped = new Map<string, ReturnType<typeof toRecipientView>[]>();

  for (const project of projects) {
    grouped.set(project.id, []);
  }

  for (const recipient of recipients ?? []) {
    const project = projects.find((entry) => entry.id === recipient.project_id);
    if (!project) {
      continue;
    }

    grouped.get(project.id)?.push(toRecipientView(recipient, project.columns));
  }

  return {
    profile,
    user,
    summaries: projects.map((project) =>
      buildProjectSummary(project, grouped.get(project.id) ?? []),
    ),
  };
}

export async function fetchProjectWorkspace(projectId: string): Promise<ProjectWorkspaceData | null> {
  const { supabase, user, profile } = await ensureProfile();

  const { data: project, error: projectError } = await supabase
    .from("projects")
    .select("*")
    .eq("id", projectId)
    .eq("user_id", user.id)
    .single();

  if (projectError || !project) {
    return null;
  }

  const { data: recipients, error: recipientError } = await supabase
    .from("project_recipients")
    .select("*")
    .eq("project_id", project.id)
    .order("created_at", { ascending: true });

  if (recipientError) {
    throw new Error(recipientError.message);
  }

  return {
    plan: profile.plan,
    userId: user.id,
    userEmail: user.email ?? "",
    project,
    recipients: (recipients ?? []).map((row) => toRecipientView(row, project.columns)),
  };
}
