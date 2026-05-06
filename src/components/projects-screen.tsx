"use client";

import { useRouter } from "next/navigation";
import { useState, useSyncExternalStore } from "react";

import {
  FREE_EMAIL_LIMIT_PER_PROJECT,
  FREE_PROJECT_LIMIT,
  buildProjectDraft,
} from "@/lib/mail-merge";
import {
  createLocalProject,
  getLocalStoreSnapshot,
  getLocalProjectSummaries,
  subscribeLocalStore,
} from "@/lib/local-mode";
import { createClient } from "@/lib/supabase/client";
import type { PlanTier, ProjectSummary } from "@/types/campaign";

import styles from "./projects-screen.module.css";

type SupabaseProjectsScreenProps = {
  mode: "supabase";
  plan: PlanTier;
  userId: string;
  userEmail: string;
  projects: ProjectSummary[];
};

type LocalProjectsScreenProps = {
  mode: "local";
};

type ProjectsScreenProps = SupabaseProjectsScreenProps | LocalProjectsScreenProps;

export function ProjectsScreen(props: ProjectsScreenProps) {
  const router = useRouter();
  const [projectName, setProjectName] = useState("");
  const [pending, setPending] = useState(false);
  const [status, setStatus] = useState("");

  const localMode = props.mode === "local";
  const localStoreSnapshot = useSyncExternalStore(
    subscribeLocalStore,
    getLocalStoreSnapshot,
    () => "",
  );
  const localSummary = localMode ? getLocalProjectSummaries(localStoreSnapshot) : null;
  const plan = localMode ? "free" : props.plan;
  const userEmail = localMode ? localSummary?.userEmail || "Local mode" : props.userEmail;
  const projects = localMode ? localSummary?.projects ?? [] : props.projects;
  const canCreateMore = plan === "payg" || projects.length < FREE_PROJECT_LIMIT;
  const planLabel = plan === "payg" ? "Pay as you go" : "Free";
  const userLabel = localMode ? "Local" : userEmail;
  const remainingProjects = plan === "payg" ? "Unlimited" : `${Math.max(0, FREE_PROJECT_LIMIT - projects.length)} left`;

  async function handleCreateProject() {
    if (!canCreateMore) {
      setStatus("Free limit reached");
      return;
    }

    setPending(true);
    setStatus("");

    if (localMode) {
      const name = projectName.trim() || `Project ${projects.length + 1}`;
      const projectId = createLocalProject(name);
      setPending(false);
      router.push(`/projects/${projectId}`);
      return;
    }

    const supabase = createClient();
    const name = projectName.trim() || `Project ${projects.length + 1}`;
    const draft = buildProjectDraft(name);

    const { data, error } = await supabase
      .from("projects")
      .insert({
        user_id: props.userId,
        name,
        subject: draft.subject,
        body: draft.body,
        columns: draft.columns,
        from_name: draft.fromName,
        reply_to: draft.replyTo,
        min_gap_seconds: draft.minGapSeconds,
      })
      .select("id")
      .single();

    setPending(false);

    if (error || !data) {
      setStatus("Create failed");
      return;
    }

    router.push(`/projects/${data.id}`);
  }

  async function handleTopbarAction() {
    if (localMode) {
      router.refresh();
      return;
    }

    const supabase = createClient();
    await supabase.auth.signOut();
    router.push("/signin");
    router.refresh();
  }

  return (
    <main className={styles.shell}>
      <header className={styles.topbar}>
        <div className={styles.brand}>
          <div>
            <p className={styles.eyebrow}>Relay</p>
            <strong>small outbound, handled cleanly</strong>
          </div>
          <div className={styles.topMeta}>
            <span className={styles.modePill}>{planLabel}</span>
            <span className={styles.userLabel}>{userLabel}</span>
          </div>
        </div>
        <button className={styles.ghostButton} type="button" onClick={() => void handleTopbarAction()}>
          {localMode ? "Refresh" : "Sign out"}
        </button>
      </header>

      <section className={styles.page}>
        <aside className={styles.sidebar}>
          <div className={styles.heroPanel}>
            <p className={styles.eyebrow}>Overview</p>
            <h1 className={styles.heroTitle}>outbound should not feel like a spreadsheet accident.</h1>
            <p className={styles.heroCopy}>
              Keep every run in one place. Write the note, clean the rows, watch what sent, and see
              what failed without losing the thread.
            </p>
            <div className={styles.heroStats}>
              <div className={styles.heroStat}>
                <span className={styles.quotaLabel}>Projects</span>
                <strong>{projects.length}</strong>
              </div>
              <div className={styles.heroStat}>
                <span className={styles.quotaLabel}>Rows per project</span>
                <strong>{FREE_EMAIL_LIMIT_PER_PROJECT}</strong>
              </div>
            </div>
          </div>

          <div className={styles.panel}>
            <div className={styles.sectionHead}>
              <div>
                <p className={styles.eyebrow}>New project</p>
                <p className={styles.sectionCopy}>One workspace per campaign, list, or weird little experiment.</p>
              </div>
              <span className={styles.inlineStat}>{remainingProjects}</span>
            </div>
            <input
              className={styles.input}
              value={projectName}
              placeholder="Project name"
              onChange={(event) => setProjectName(event.target.value)}
            />
            <button
              className={styles.primaryButton}
              disabled={pending || !canCreateMore}
              type="button"
              onClick={() => void handleCreateProject()}
            >
              {pending ? "Creating..." : "Create"}
            </button>
            {status ? <p className={styles.status}>{status}</p> : null}
          </div>

          <div className={styles.panel}>
            <div className={styles.sectionHead}>
              <div>
                <p className={styles.eyebrow}>Plan</p>
                <p className={styles.sectionCopy}>Limits, but stated plainly.</p>
              </div>
              <div className={styles.planPills}>
                <span className={styles.activePill}>Free</span>
                <span className={styles.mutedPill}>Pay as you go</span>
              </div>
            </div>

            <div className={styles.quotaGrid}>
              <div className={styles.quotaCard}>
                <span className={styles.quotaLabel}>Projects</span>
                <strong>{projects.length}</strong>
              </div>
              <div className={styles.quotaCard}>
                <span className={styles.quotaLabel}>Rows</span>
                <strong>{FREE_EMAIL_LIMIT_PER_PROJECT}</strong>
              </div>
            </div>
          </div>
        </aside>

        <section className={styles.content}>
          <div className={styles.contentHead}>
            <div>
              <p className={styles.eyebrow}>Projects</p>
              <h1 className={styles.title}>pick a workspace and get your bearings.</h1>
            </div>
            <span className={styles.countPill}>{projects.length}</span>
          </div>

          <div className={styles.projectGrid}>
            {projects.length === 0 ? (
              <div className={styles.emptyCard}>
                <p className={styles.eyebrow}>Nothing yet</p>
                <strong>No projects yet.</strong>
                <p>Make the first one and Relay will keep the list, the copy, and the send state together.</p>
              </div>
            ) : null}

            {projects.map((project) => (
              <button
                className={styles.projectCard}
                key={project.id}
                type="button"
                onClick={() => router.push(`/projects/${project.id}`)}
              >
                <div className={styles.cardHead}>
                  <div>
                    <p className={styles.cardEyebrow}>Workspace</p>
                    <h2 className={styles.projectName}>{project.name}</h2>
                  </div>
                  <span className={styles.openTag}>Open</span>
                </div>
                <div className={styles.cardMeta}>
                  <span className={styles.activePill}>{project.sent} sent</span>
                  <span className={styles.mutedPill}>{project.pending} queued</span>
                  <span className={styles.failedPill}>{project.failed} failed</span>
                </div>
                <div className={styles.cardFooter}>
                  <p className={styles.rowCount}>{project.total} rows tracked</p>
                  <span className={styles.cardArrow}>Enter</span>
                </div>
              </button>
            ))}
          </div>
        </section>
      </section>
    </main>
  );
}
