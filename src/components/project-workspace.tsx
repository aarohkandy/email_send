"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import {
  FREE_EMAIL_LIMIT_PER_PROJECT,
  buildColumnSchema,
  buildFieldMap,
  formatShortTime,
  getRowIssues,
  parseSpreadsheet,
  sortRecipients,
} from "@/lib/mail-merge";
import {
  getLocalStoreSnapshot,
  getLocalWorkspace,
  saveLocalWorkspace,
  subscribeLocalStore,
} from "@/lib/local-mode";
import { createClient } from "@/lib/supabase/client";
import type {
  GmailDraft,
  ProjectRecord,
  ProjectWorkspaceData,
  RecipientFields,
  RecipientView,
  SendStepResponse,
  SendTestResponse,
} from "@/types/campaign";

import styles from "./project-workspace.module.css";

type SupabaseProjectWorkspaceProps = {
  mode: "supabase";
  workspace: ProjectWorkspaceData;
};

type LocalProjectWorkspaceProps = {
  mode: "local";
  projectId: string;
};

type ProjectWorkspaceProps = SupabaseProjectWorkspaceProps | LocalProjectWorkspaceProps;

type DraftRow = {
  id: string;
  fields: RecipientFields;
};

function sleep(ms: number) {
  return new Promise((resolve) => {
    window.setTimeout(resolve, ms);
  });
}

function clamp(value: number, min: number, max: number) {
  return Math.min(Math.max(value, min), max);
}

function createDraftRow(columns: string[], source?: RecipientFields): DraftRow {
  return {
    id: `draft-${crypto.randomUUID()}`,
    fields: buildFieldMap(columns, source),
  };
}

function rowHasValues(fields: RecipientFields, columns: string[]) {
  return columns.some((column) => (fields[column] ?? "").trim().length > 0);
}

export function ProjectWorkspace(props: ProjectWorkspaceProps) {
  const localMode = props.mode === "local";
  const supabase = localMode ? null : createClient();

  const localProjectId = localMode ? props.projectId : "";
  const hydrated = useSyncExternalStore(subscribeLocalStore, () => true, () => false);
  const localStoreSnapshot = useSyncExternalStore(
    subscribeLocalStore,
    getLocalStoreSnapshot,
    () => "",
  );
  const localWorkspace =
    localMode && hydrated ? getLocalWorkspace(localProjectId, localStoreSnapshot) : null;

  const [supabaseProject, setSupabaseProject] = useState<ProjectRecord | null>(
    localMode ? null : props.workspace.project,
  );
  const [supabaseRecipients, setSupabaseRecipients] = useState<RecipientView[]>(
    localMode ? [] : props.workspace.recipients,
  );
  const [supabaseSenderEmail] = useState(localMode ? "" : props.workspace.userEmail);
  const [appPassword, setAppPassword] = useState("");
  const [status, setStatus] = useState("Ready");
  const [busy, setBusy] = useState<"idle" | "saving" | "testing" | "sending" | "pasting">(
    "idle",
  );
  const [senderOpen, setSenderOpen] = useState(false);
  const [paneRatio, setPaneRatio] = useState(36);
  const [draftRows, setDraftRows] = useState<DraftRow[]>(() => [createDraftRow(["email"])]);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);

  const workspace = localMode ? localWorkspace : props.workspace;
  const project = localMode ? localWorkspace?.project ?? null : supabaseProject;
  const recipients = localMode ? localWorkspace?.recipients ?? [] : supabaseRecipients;
  const senderEmail = localMode ? localWorkspace?.userEmail ?? "" : supabaseSenderEmail;

  const columnSchema = useMemo(() => {
    if (!project) {
      return {
        ordered: ["email"],
        active: ["email"],
        stale: [],
      };
    }

    return buildColumnSchema(project.subject, project.body, project.columns);
  }, [project]);
  const orderedColumns = columnSchema.ordered;
  const activeTokens = columnSchema.active.filter((column) => column !== "email");
  const staleColumns = new Set(columnSchema.stale);
  const projectKey = project?.id ?? "relay";

  const pageRef = useRef<HTMLElement | null>(null);
  const sheetViewportRef = useRef<HTMLDivElement | null>(null);
  const draggingRef = useRef(false);
  const draftCommitRef = useRef(new Set<string>());
  const shouldSnapBottomRef = useRef(true);
  const loadedPaneKeyRef = useRef<string | null>(null);

  useEffect(() => {
    if (typeof window === "undefined" || !projectKey || projectKey === "relay") {
      return;
    }

    if (loadedPaneKeyRef.current === projectKey) {
      return;
    }

    const stored = Number(window.localStorage.getItem(`relay.pane.${projectKey}`));
    if (Number.isFinite(stored)) {
      const nextRatio = clamp(stored, 28, 58);
      const frame = window.requestAnimationFrame(() => {
        setPaneRatio((current) => (current === nextRatio ? current : nextRatio));
        loadedPaneKeyRef.current = projectKey;
      });

      return () => {
        window.cancelAnimationFrame(frame);
      };
    }

    loadedPaneKeyRef.current = projectKey;
  }, [projectKey]);

  useEffect(() => {
    if (typeof window === "undefined" || !projectKey || projectKey === "relay") {
      return;
    }

    window.localStorage.setItem(`relay.pane.${projectKey}`, String(paneRatio));
  }, [paneRatio, projectKey]);

  useEffect(() => {
    function handlePointerMove(event: PointerEvent) {
      if (!draggingRef.current || !pageRef.current) {
        return;
      }

      const rect = pageRef.current.getBoundingClientRect();
      const next = ((event.clientX - rect.left) / rect.width) * 100;
      setPaneRatio(clamp(next, 28, 58));
    }

    function handlePointerUp() {
      draggingRef.current = false;
    }

    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerup", handlePointerUp);

    return () => {
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", handlePointerUp);
    };
  }, []);

  useEffect(() => {
    if (!shouldSnapBottomRef.current || !sheetViewportRef.current) {
      return;
    }

    window.requestAnimationFrame(() => {
      if (!sheetViewportRef.current) {
        return;
      }

      sheetViewportRef.current.scrollTop = sheetViewportRef.current.scrollHeight;
      shouldSnapBottomRef.current = false;
    });
  }, [draftRows.length, recipients.length]);

  if (localMode && !hydrated) {
    return (
      <main className={styles.shell}>
        <section className={styles.emptyState}>Loading...</section>
      </main>
    );
  }

  if (!workspace || !project) {
    return (
      <main className={styles.shell}>
        <section className={styles.emptyState}>
          <p>Project not found.</p>
          <Link className={styles.ghostButton} href="/projects">
            Projects
          </Link>
        </section>
      </main>
    );
  }

  const activeProject: ProjectRecord = {
    ...project,
    columns: orderedColumns,
  };
  const activeWorkspace = workspace;
  const sortedRows = sortRecipients(recipients);
  const sentRows = sortedRows.filter((row) => row.status === "sent");
  const pendingRows = sortedRows.filter((row) => row.status !== "sent");
  const selectedRows = pendingRows.filter((row) => selectedIds.includes(row.id));
  const sentCount = sentRows.length;
  const issueCount = pendingRows.reduce(
    (count, row) => count + (getRowIssues(row, activeTokens).length > 0 ? 1 : 0),
    0,
  );
  const hasTemplate =
    activeProject.subject.trim().length > 0 && activeProject.body.trim().length > 0;
  const hasPassword = appPassword.trim().length > 0;
  const hasSenderEmail = senderEmail.trim().length > 0;
  const allChecked =
    pendingRows.length > 0 && pendingRows.every((row) => selectedIds.includes(row.id));
  const remainingFree =
    activeWorkspace.plan === "free"
      ? Math.max(0, FREE_EMAIL_LIMIT_PER_PROJECT - sentCount)
      : Number.POSITIVE_INFINITY;
  const remainingFreeLabel =
    activeWorkspace.plan === "free" ? String(remainingFree) : "Unlimited";

  function saveLocalSnapshot(
    nextProject: ProjectRecord | null,
    nextRecipients: RecipientView[],
    nextSenderEmail: string,
  ) {
    if (!nextProject) {
      return;
    }

    saveLocalWorkspace({
      plan: "free",
      userId: "local-user",
      userEmail: nextSenderEmail,
      project: {
        ...nextProject,
        columns: buildColumnSchema(nextProject.subject, nextProject.body, nextProject.columns).ordered,
        updated_at: new Date().toISOString(),
      },
      recipients: nextRecipients,
    });
  }

  function updateProject(nextProject: ProjectRecord) {
    const syncedProject = {
      ...nextProject,
      columns: buildColumnSchema(nextProject.subject, nextProject.body, nextProject.columns).ordered,
    };

    if (localMode) {
      saveLocalSnapshot(syncedProject, recipients, senderEmail);
      return;
    }

    setSupabaseProject(syncedProject);
  }

  function updateRecipients(nextRecipients: RecipientView[]) {
    if (localMode) {
      saveLocalSnapshot(activeProject, nextRecipients, senderEmail);
      return;
    }

    setSupabaseRecipients(nextRecipients);
  }

  function updateSenderEmail(nextSenderEmail: string) {
    if (localMode) {
      saveLocalSnapshot(activeProject, recipients, nextSenderEmail);
    }
  }

  function buildDraft(): GmailDraft {
    return {
      gmailEmail: senderEmail,
      appPassword,
      fromName: activeProject.from_name,
      replyTo: activeProject.reply_to,
    };
  }

  async function persistProject(nextProject = activeProject, nextSenderEmail = senderEmail) {
    const syncedProject = {
      ...nextProject,
      columns: buildColumnSchema(nextProject.subject, nextProject.body, nextProject.columns).ordered,
    };

    if (localMode) {
      saveLocalSnapshot(syncedProject, recipients, nextSenderEmail);
      setStatus("Saved");
      return true;
    }

    if (!supabase) {
      return false;
    }

    setBusy("saving");

    const { error } = await supabase
      .from("projects")
      .update({
        name: syncedProject.name,
        subject: syncedProject.subject,
        body: syncedProject.body,
        columns: syncedProject.columns,
        from_name: syncedProject.from_name,
        reply_to: syncedProject.reply_to,
        min_gap_seconds: syncedProject.min_gap_seconds,
      })
      .eq("id", syncedProject.id);

    setBusy("idle");

    if (error) {
      setStatus("Save failed");
      return false;
    }

    setSupabaseProject(syncedProject);
    setStatus("Saved");
    return true;
  }

  async function deleteRecipient(recipientId: string) {
    const nextRecipients = recipients.filter((row) => row.id !== recipientId);
    setSelectedIds((current) => current.filter((id) => id !== recipientId));

    if (localMode) {
      saveLocalSnapshot(activeProject, nextRecipients, senderEmail);
      setStatus("Row cleared");
      return;
    }

    if (!supabase) {
      return;
    }

    setSupabaseRecipients(nextRecipients);

    const { error } = await supabase.from("project_recipients").delete().eq("id", recipientId);

    if (error) {
      setStatus("Row failed");
      return;
    }

    setStatus("Row cleared");
  }

  function editRecipientField(recipientId: string, column: string, value: string) {
    const nextRecipients = recipients.map((row) => {
      if (row.id !== recipientId) {
        return row;
      }

      const fields = buildFieldMap(orderedColumns, {
        ...row.fields,
        [column]: value,
      });
      const nextStatus = row.status === "sent" ? row.status : ("pending" as const);

      return {
        ...row,
        email: fields.email,
        fields,
        status: nextStatus,
        error: null,
        message_id: row.status === "sent" ? row.message_id : null,
        sent_at: row.status === "sent" ? row.sent_at : null,
        updated_at: new Date().toISOString(),
      };
    });

    updateRecipients(nextRecipients);
  }

  async function persistRecipient(recipientId: string) {
    const row = recipients.find((entry) => entry.id === recipientId);
    if (!row) {
      return;
    }

    if (row.status !== "sent" && !rowHasValues(row.fields, orderedColumns)) {
      await deleteRecipient(recipientId);
      return;
    }

    const nextFields = buildFieldMap(orderedColumns, row.fields);

    if (localMode) {
      saveLocalSnapshot(activeProject, recipients, senderEmail);
      setStatus("Saved");
      return;
    }

    if (!supabase) {
      return;
    }

    const { error } = await supabase
      .from("project_recipients")
      .update({
        email: nextFields.email,
        fields: nextFields,
        status: row.status === "sent" ? row.status : "pending",
        error: row.status === "sent" ? row.error : null,
        message_id: row.status === "sent" ? row.message_id : null,
        sent_at: row.status === "sent" ? row.sent_at : null,
      })
      .eq("id", recipientId);

    if (error) {
      setStatus("Row failed");
      return;
    }

    setStatus("Saved");
  }

  function extendDraftRow(draftId: string, column: string, value: string) {
    let appended = false;

    setDraftRows((current) => {
      const next = current.map((row, index) => {
        if (row.id !== draftId) {
          return row;
        }

        const before = rowHasValues(row.fields, orderedColumns);
        const draft = {
          ...row,
          fields: buildFieldMap(orderedColumns, {
            ...row.fields,
            [column]: value,
          }),
        };

        const after = rowHasValues(draft.fields, orderedColumns);
        if (!before && after && index === current.length - 1) {
          appended = true;
        }

        return draft;
      });

      return appended ? [...next, createDraftRow(orderedColumns)] : next;
    });

    if (appended) {
      shouldSnapBottomRef.current = true;
    }
  }

  async function commitDraftRow(draftId: string) {
    if (draftCommitRef.current.has(draftId)) {
      return;
    }

    const draft = draftRows.find((row) => row.id === draftId);
    if (!draft || !rowHasValues(draft.fields, orderedColumns)) {
      return;
    }

    draftCommitRef.current.add(draftId);

    const nextFields = buildFieldMap(orderedColumns, draft.fields);
    const now = new Date().toISOString();

    if (localMode) {
      const nextRow: RecipientView = {
        id: crypto.randomUUID(),
        project_id: activeProject.id,
        email: nextFields.email,
        fields: nextFields,
        status: "pending",
        error: null,
        message_id: null,
        sent_at: null,
        created_at: now,
        updated_at: now,
      };

      saveLocalSnapshot(activeProject, [...recipients, nextRow], senderEmail);
      setDraftRows((current) => {
        const filtered = current.filter((row) => row.id !== draftId);
        return filtered.length > 0 ? filtered : [createDraftRow(orderedColumns)];
      });
      setStatus("Row added");
      draftCommitRef.current.delete(draftId);
      return;
    }

    if (!supabase) {
      draftCommitRef.current.delete(draftId);
      return;
    }

    const { data, error } = await supabase
      .from("project_recipients")
      .insert({
        project_id: activeProject.id,
        email: nextFields.email,
        fields: nextFields,
        status: "pending",
      })
      .select("*")
      .single();

    draftCommitRef.current.delete(draftId);

    if (error || !data) {
      setStatus("Row failed");
      return;
    }

    setSupabaseRecipients([
      ...recipients,
      {
        ...data,
        fields: nextFields,
      },
    ]);
    setDraftRows((current) => {
      const filtered = current.filter((row) => row.id !== draftId);
      return filtered.length > 0 ? filtered : [createDraftRow(orderedColumns)];
    });
    setStatus("Row added");
  }

  async function handlePasteRows() {
    if (!navigator.clipboard?.readText) {
      setStatus("Clipboard blocked");
      return;
    }

    setBusy("pasting");

    let text = "";

    try {
      text = await navigator.clipboard.readText();
    } catch {
      setBusy("idle");
      setStatus("Clipboard blocked");
      return;
    }

    const parsed = parseSpreadsheet(text);
    if (parsed.issues.length > 0) {
      setBusy("idle");
      setStatus(parsed.issues[0]);
      return;
    }

    const rows = parsed.rows.map((row) => buildFieldMap(orderedColumns, row.fields));
    const now = new Date().toISOString();

    if (localMode) {
      const nextRows: RecipientView[] = rows.map((fields) => ({
        id: crypto.randomUUID(),
        project_id: activeProject.id,
        email: fields.email,
        fields,
        status: "pending",
        error: null,
        message_id: null,
        sent_at: null,
        created_at: now,
        updated_at: now,
      }));

      saveLocalSnapshot(activeProject, [...recipients, ...nextRows], senderEmail);
      shouldSnapBottomRef.current = true;
      setBusy("idle");
      setStatus(`Pasted ${rows.length}`);
      return;
    }

    if (!supabase) {
      setBusy("idle");
      return;
    }

    const { data, error } = await supabase
      .from("project_recipients")
      .insert(
        rows.map((fields) => ({
          project_id: activeProject.id,
          email: fields.email,
          fields,
          status: "pending" as const,
        })),
      )
      .select("*");

    setBusy("idle");

    if (error) {
      setStatus("Paste failed");
      return;
    }

    setSupabaseRecipients([
      ...recipients,
      ...((data ?? []).map((row) => ({
        ...row,
        fields: buildFieldMap(orderedColumns, row.fields as Record<string, string>),
      })) as RecipientView[]),
    ]);
    shouldSnapBottomRef.current = true;
    setStatus(`Pasted ${rows.length}`);
  }

  async function handleSendTest() {
    if (!hasSenderEmail) {
      setStatus("Add Gmail");
      return;
    }

    if (!hasPassword) {
      setStatus("Add password");
      return;
    }

    setBusy("testing");

    const response = await fetch("/api/send/test", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        draft: buildDraft(),
        testRecipient: senderEmail,
      }),
    });

    const result = (await response.json()) as SendTestResponse;
    setBusy("idle");
    setStatus(result.message);
  }

  async function handleSend(mode: "all" | "selected") {
    if (!hasSenderEmail) {
      setStatus("Add Gmail");
      setSenderOpen(true);
      return;
    }

    if (!hasPassword) {
      setStatus("Add password");
      setSenderOpen(true);
      return;
    }

    if (!hasTemplate) {
      setStatus("Add template");
      return;
    }

    const saved = await persistProject(activeProject, senderEmail);
    if (!saved) {
      return;
    }

    const candidates =
      mode === "selected" ? pendingRows.filter((row) => selectedIds.includes(row.id)) : pendingRows;

    if (candidates.length === 0) {
      setStatus(mode === "selected" ? "Pick rows" : "No rows");
      return;
    }

    const queue =
      activeWorkspace.plan === "free" ? candidates.slice(0, remainingFree) : candidates;
    if (queue.length === 0) {
      setStatus("Limit reached");
      return;
    }

    setBusy("sending");
    let workingRecipients = [...recipients];

    for (let index = 0; index < queue.length; index += 1) {
      const row = queue[index];

      workingRecipients = workingRecipients.map((entry) =>
        entry.id === row.id
          ? {
              ...entry,
              status: "sending",
              error: null,
              updated_at: new Date().toISOString(),
            }
          : entry,
      );

      if (localMode) {
        saveLocalSnapshot(activeProject, workingRecipients, senderEmail);
      } else {
        setSupabaseRecipients(workingRecipients);
      }

      const response = await fetch("/api/send/step", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          projectId: activeProject.id,
          recipientId: row.id,
          draft: buildDraft(),
          project: localMode ? activeProject : undefined,
          recipient: localMode ? row : undefined,
        }),
      });

      const result = (await response.json()) as SendStepResponse;

      if (result.ok) {
        workingRecipients = workingRecipients.map((entry) =>
          entry.id === row.id
            ? {
                ...entry,
                status: "sent",
                error: null,
                message_id: result.messageId ?? null,
                sent_at: result.sentAt ?? new Date().toISOString(),
                updated_at: new Date().toISOString(),
              }
            : entry,
        );
      } else {
        workingRecipients = workingRecipients.map((entry) =>
          entry.id === row.id
            ? {
                ...entry,
                status: "failed",
                error: result.message,
                updated_at: new Date().toISOString(),
              }
            : entry,
        );
      }

      if (localMode) {
        saveLocalSnapshot(activeProject, workingRecipients, senderEmail);
      } else {
        setSupabaseRecipients(workingRecipients);
      }

      setStatus(result.message);

      if (result.fatal) {
        break;
      }

      if (index < queue.length - 1) {
        await sleep(activeProject.min_gap_seconds * 1000);
      }
    }

    setBusy("idle");
    setSelectedIds([]);
  }

  function toggleRecipient(recipientId: string, checked: boolean) {
    setSelectedIds((current) =>
      checked ? [...new Set([...current, recipientId])] : current.filter((id) => id !== recipientId),
    );
  }

  function toggleAll(checked: boolean) {
    setSelectedIds(checked ? pendingRows.map((row) => row.id) : []);
  }

  function handleResizeStart() {
    draggingRef.current = true;
  }

  return (
    <main className={styles.shell}>
      <header className={styles.topbar}>
        <div className={styles.projectMeta}>
          <p className={styles.kicker}>Relay workspace</p>
          <div className={styles.titleRow}>
            <strong>{activeProject.name}</strong>
            <span className={styles.planPill}>
              {activeWorkspace.plan === "free" ? "Free" : "Pay as you go"}
            </span>
          </div>
          <div className={styles.metaRow}>
            <span>{localMode ? "Local mode" : senderEmail || "Google connected"}</span>
            <span>Status: {status}</span>
          </div>
          <p className={styles.workspaceCopy}>
            Write the email, clean the list, and send only when it actually looks right.
          </p>
        </div>

        <div className={styles.topActions}>
          <button
            className={styles.ghostButton}
            type="button"
            onClick={() => setSenderOpen((current) => !current)}
          >
            Gmail
          </button>
          <Link className={styles.ghostButton} href="/projects">
            Projects
          </Link>
        </div>
      </header>

      {senderOpen ? (
        <section className={styles.senderSheet}>
          <div className={styles.senderHead}>
            <div>
              <p>Gmail sender</p>
              <span className={styles.sheetSubcopy}>Set the identity and password used for sends.</span>
            </div>
            <button
              aria-label="Close sender panel"
              className={styles.closeButton}
              type="button"
              onClick={() => setSenderOpen(false)}
            >
              x
            </button>
          </div>

          <label className={styles.field}>
            <span>Email</span>
            <input
              className={styles.input}
              disabled={!localMode}
              placeholder={localMode ? "you@gmail.com" : ""}
              readOnly={!localMode}
              value={senderEmail}
              onBlur={() => {
                void persistProject(activeProject, senderEmail);
              }}
              onChange={(event) => {
                if (localMode) {
                  updateSenderEmail(event.target.value);
                }
              }}
            />
          </label>

          <label className={styles.field}>
            <span>App password</span>
            <input
              className={styles.input}
              type="password"
              value={appPassword}
              onChange={(event) => setAppPassword(event.target.value)}
            />
          </label>

          <div className={styles.senderActions}>
            <button
              className={styles.secondaryButton}
              disabled={busy !== "idle"}
              type="button"
              onClick={() => void handleSendTest()}
            >
              Test
            </button>
            <button
              className={styles.ghostButton}
              disabled={busy !== "idle"}
              type="button"
              onClick={() => setSenderOpen(false)}
            >
              Done
            </button>
          </div>
        </section>
      ) : null}

      <section
        className={styles.page}
        ref={pageRef}
        style={{ "--left-pane": `${paneRatio}%` } as React.CSSProperties}
      >
        <aside className={styles.templatePane}>
          <div className={styles.templateHead}>
            <div>
              <p className={styles.paneLabel}>Template</p>
              <h2 className={styles.paneTitle}>write the note before you let the rows take over.</h2>
              <p className={styles.sheetSubcopy}>
                Tokens below are inferred from your subject, body, and current columns.
              </p>
              <div className={styles.tokenRow}>
                <span className={styles.tokenChip}>email</span>
                {activeTokens.map((token) => (
                  <span className={styles.tokenChip} key={token}>
                    {token}
                  </span>
                ))}
                {columnSchema.stale.map((token) => (
                  <span className={styles.tokenChipMuted} key={token}>
                    {token}
                  </span>
                ))}
              </div>
            </div>
            <button
              className={styles.secondaryButton}
              disabled={busy !== "idle"}
              type="button"
              onClick={() => void persistProject(activeProject, senderEmail)}
            >
              Save
            </button>
          </div>

          <label className={styles.field}>
            <span>Subject</span>
            <input
              className={styles.input}
              placeholder="Quick note for {{first_name}}"
              value={activeProject.subject}
              onBlur={() => {
                void persistProject(activeProject, senderEmail);
              }}
              onChange={(event) => {
                updateProject({
                  ...activeProject,
                  subject: event.target.value,
                  columns: buildColumnSchema(
                    event.target.value,
                    activeProject.body,
                    activeProject.columns,
                  ).ordered,
                });
              }}
            />
          </label>

          <label className={`${styles.field} ${styles.growField}`}>
            <span>Body</span>
            <textarea
              className={styles.templateBody}
              placeholder={"Hi {{first_name}},\n\nWanted to reach out about...\n"}
              value={activeProject.body}
              onBlur={() => {
                void persistProject(activeProject, senderEmail);
              }}
              onChange={(event) => {
                updateProject({
                  ...activeProject,
                  body: event.target.value,
                  columns: buildColumnSchema(
                    activeProject.subject,
                    event.target.value,
                    activeProject.columns,
                  ).ordered,
                });
              }}
            />
          </label>

          <div className={styles.summaryGrid}>
            <div className={styles.summaryCard}>
              <span>Pending rows</span>
              <strong>{pendingRows.length}</strong>
            </div>
            <div className={styles.summaryCard}>
              <span>Sent</span>
              <strong>{sentCount}</strong>
            </div>
            <div className={styles.summaryCard}>
              <span>Issues</span>
              <strong>{issueCount}</strong>
            </div>
            <div className={styles.summaryCard}>
              <span>Free remaining</span>
              <strong>{remainingFreeLabel}</strong>
            </div>
          </div>
        </aside>

        <button
          aria-label="Resize panes"
          className={styles.resizeHandle}
          type="button"
          onPointerDown={handleResizeStart}
        >
          <span />
        </button>

        <section className={styles.sheetPane}>
          <div className={styles.sheetToolbar}>
            <div className={styles.toolbarLead}>
              <div>
                <p className={styles.paneLabel}>Recipients</p>
                <h2 className={styles.paneTitle}>read the room, then send.</h2>
              </div>
              <div className={styles.sheetSignals}>
                <span className={hasTemplate ? styles.signalGood : styles.signalMuted}>Template</span>
                <span className={hasSenderEmail && hasPassword ? styles.signalGood : styles.signalMuted}>
                  Gmail
                </span>
                <span className={issueCount === 0 ? styles.signalGood : styles.signalWarn}>
                  {issueCount === 0 ? "Ready" : `${issueCount} issues`}
                </span>
                {activeWorkspace.plan === "free" ? (
                  <span className={styles.signalMuted}>{remainingFree} left</span>
                ) : null}
              </div>
            </div>

            <div className={styles.toolbarActions}>
              <button
                className={styles.secondaryButton}
                disabled={busy !== "idle"}
                type="button"
                onClick={() => void handlePasteRows()}
              >
                Paste
              </button>
              <button
                className={styles.primaryButton}
                disabled={busy !== "idle" || !hasTemplate || !hasPassword || !hasSenderEmail}
                type="button"
                onClick={() => void handleSend("all")}
              >
                Send all
              </button>
              <button
                className={styles.secondaryButton}
                disabled={
                  busy !== "idle" ||
                  !hasTemplate ||
                  !hasPassword ||
                  !hasSenderEmail ||
                  selectedRows.length === 0
                }
                type="button"
                onClick={() => void handleSend("selected")}
              >
                Send selected
              </button>
            </div>
          </div>

          <div className={styles.sheetViewport} ref={sheetViewportRef}>
            <table className={styles.table}>
              <thead>
                <tr>
              <th className={styles.checkboxCol}>
                    <input
                      aria-label="Select all unsent rows"
                      checked={allChecked}
                      className={styles.checkbox}
                      disabled={pendingRows.length === 0}
                      type="checkbox"
                      onChange={(event) => toggleAll(event.target.checked)}
                    />
                  </th>
                  <th>Status</th>
                  {orderedColumns.map((column) => (
                    <th
                      className={staleColumns.has(column) ? styles.staleHeader : undefined}
                      key={column}
                    >
                      {column}
                    </th>
                  ))}
                  <th>Sent</th>
                </tr>
              </thead>

              <tbody>
                {sentRows.map((row) => {
                  const issues = getRowIssues(row, activeTokens);

                  return (
                    <tr className={styles.sentRow} key={row.id}>
                      <td className={styles.checkboxCol}>
                        <input
                          aria-label={`Select ${row.email}`}
                          checked={false}
                          className={styles.checkbox}
                          disabled
                          type="checkbox"
                        />
                      </td>
                      <td>
                        <div className={styles.statusCell}>
                          <span className={styles.signalMuted}>sent</span>
                          {issues.length > 0 ? <span className={styles.helper}>{issues.join(", ")}</span> : null}
                        </div>
                      </td>
                      {orderedColumns.map((column) => (
                        <td
                          className={staleColumns.has(column) ? styles.staleCell : undefined}
                          key={`${row.id}-${column}`}
                        >
                          <input
                            className={styles.cellInput}
                            disabled
                            value={row.fields[column] ?? ""}
                          />
                        </td>
                      ))}
                      <td>{formatShortTime(row.sent_at)}</td>
                    </tr>
                  );
                })}

                {pendingRows.map((row) => {
                  const issues = getRowIssues(row, activeTokens);

                  return (
                    <tr className={row.status === "failed" ? styles.failedRow : undefined} key={row.id}>
                      <td className={styles.checkboxCol}>
                        <input
                          aria-label={`Select ${row.email}`}
                          checked={selectedIds.includes(row.id)}
                          className={styles.checkbox}
                          type="checkbox"
                          onChange={(event) => toggleRecipient(row.id, event.target.checked)}
                        />
                      </td>
                      <td>
                        <div className={styles.statusCell}>
                          <span
                            className={
                              row.status === "failed" ? styles.signalWarn : styles.signalMuted
                            }
                          >
                            {row.status}
                          </span>
                          {issues.length > 0 ? <span className={styles.helper}>{issues.join(", ")}</span> : null}
                          {row.error ? <span className={styles.helper}>{row.error}</span> : null}
                        </div>
                      </td>
                      {orderedColumns.map((column) => (
                        <td
                          className={staleColumns.has(column) ? styles.staleCell : undefined}
                          key={`${row.id}-${column}`}
                        >
                          <input
                            className={styles.cellInput}
                            value={row.fields[column] ?? ""}
                            onBlur={() => {
                              void persistRecipient(row.id);
                            }}
                            onChange={(event) => {
                              editRecipientField(row.id, column, event.target.value);
                            }}
                          />
                        </td>
                      ))}
                      <td>{formatShortTime(row.sent_at)}</td>
                    </tr>
                  );
                })}

                {draftRows.map((row, index) => (
                  <tr
                    className={styles.draftRow}
                    key={row.id}
                    onBlur={(event) => {
                      const nextTarget = event.relatedTarget as Node | null;
                      if (!event.currentTarget.contains(nextTarget)) {
                        void commitDraftRow(row.id);
                      }
                    }}
                  >
                    <td className={styles.checkboxCol} />
                    <td>
                      <div className={styles.statusCell}>
                        <span className={styles.signalDraft}>{index === draftRows.length - 1 ? "new" : "draft"}</span>
                      </div>
                    </td>
                    {orderedColumns.map((column) => (
                      <td
                        className={staleColumns.has(column) ? styles.staleCell : undefined}
                        key={`${row.id}-${column}`}
                      >
                        <input
                          className={styles.cellInput}
                          placeholder={index === draftRows.length - 1 ? column : ""}
                          value={row.fields[column] ?? ""}
                          onChange={(event) => {
                            extendDraftRow(row.id, column, event.target.value);
                          }}
                        />
                      </td>
                    ))}
                    <td />
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </section>
    </main>
  );
}
