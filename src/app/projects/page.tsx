import { ProjectsScreen } from "@/components/projects-screen";
import { fetchProjectSummaries } from "@/lib/server/projects";
import { isSupabaseConfigured } from "@/lib/supabase/env";

export const dynamic = "force-dynamic";

export default async function ProjectsPage() {
  if (!isSupabaseConfigured()) {
    return <ProjectsScreen mode="local" />;
  }

  const { profile, user, summaries } = await fetchProjectSummaries();

  return (
    <ProjectsScreen
      mode="supabase"
      plan={profile.plan}
      projects={summaries}
      userEmail={user.email ?? ""}
      userId={user.id}
    />
  );
}
