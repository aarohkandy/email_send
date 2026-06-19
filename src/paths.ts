import { join } from "node:path";

export function campaignRoot(cwd = process.cwd()) {
  return join(cwd, "campaigns");
}

export function campaignDir(slug: string, cwd = process.cwd()) {
  return join(campaignRoot(cwd), slug);
}

export function campaignPaths(slug: string, cwd = process.cwd()) {
  const dir = campaignDir(slug, cwd);

  return {
    dir,
    recipients: join(dir, "recipients.csv"),
    subject: join(dir, "template.subject.txt"),
    body: join(dir, "template.body.txt"),
    config: join(dir, "config.json"),
    state: join(dir, "state.json"),
    logs: join(dir, "logs"),
    events: join(dir, "logs", "events.jsonl"),
    workerPid: join(dir, "logs", "worker.pid"),
    workerOut: join(dir, "logs", "worker.out.log"),
    workerErr: join(dir, "logs", "worker.err.log"),
    out: join(dir, "out"),
    sent: join(dir, "out", "sent.csv"),
    failed: join(dir, "out", "failed.csv"),
    drafts: join(dir, "out", "drafts.csv"),
  };
}

export function schedulerRoot(cwd = process.cwd()) {
  return join(cwd, "scheduler");
}

export function schedulerPaths(cwd = process.cwd()) {
  const root = schedulerRoot(cwd);

  return {
    root,
    jobs: join(root, "jobs.json"),
    logs: join(root, "logs"),
    events: join(root, "logs", "events.jsonl"),
    checkerOut: join(root, "logs", "checker.out.log"),
    checkerErr: join(root, "logs", "checker.err.log"),
  };
}

export function ledgerRoot(cwd = process.cwd()) {
  return join(cwd, "ledgers");
}

export function cloudQueueRoot(cwd = process.cwd()) {
  return join(cwd, "cloud-queues");
}

export function cloudQueuePath(slug: string, cwd = process.cwd()) {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  return join(cloudQueueRoot(cwd), `${slug}-${stamp}.json`);
}

export function globalLedgerPaths(cwd = process.cwd()) {
  const root = ledgerRoot(cwd);

  return {
    root,
    sentEmails: join(root, "global-sent-emails.tsv"),
    readme: join(root, "README.txt"),
  };
}
