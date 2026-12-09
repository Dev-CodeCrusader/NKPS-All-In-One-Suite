import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  agentState,
  AGENT_STATE_LABEL,
  formatBytes,
  formatPairingCode,
  isFinalJobStatus,
  type AgentOverview,
  type NewAgent,
} from '@nkps/shared';
import { RequirePermission } from '../../../access/RequirePermission';
import { useAccess } from '../../../access/AccessProvider';
import { useBranch } from '../../../branch/BranchProvider';
import { friendlyError } from '../../../lib/errors';
import { formatDateTime } from '../../../lib/format';
import { timeAgo } from '../../../shell/NotificationBell';
import {
  Badge,
  Button,
  DataState,
  Field,
  Modal,
  Notice,
  PageHeader,
  ResponsiveTable,
  inputCls,
} from '../../../ui';
import {
  cancelAgentJob,
  createAgent,
  getAgentJob,
  listAgentJobs,
  listAgents,
  newPairingCode,
  revokeAgent,
  sendPing,
} from '../api';
import {
  canCancelJob,
  JOB_STATUS_LABEL,
  JOB_STATUS_TONE,
  jobSummary,
  jobTypeLabel,
  minutesLeft,
  pingOutcome,
  STATE_TONE,
  type PingOutcome,
} from '../agentsView';

const REFRESH_MS = 15_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The one-time pairing code, with the steps to use it. Shown right after creating an agent or asking for a new code. */
function PairingCode({
  agentName,
  code,
  onClose,
}: {
  agentName: string;
  code: NewAgent;
  onClose: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const shown = formatPairingCode(code.pairing_code);
  const mins = minutesLeft(code.expires_at);
  async function copy() {
    try {
      await navigator.clipboard.writeText(shown);
      setCopied(true);
    } catch {
      setCopied(false); // the code is on screen; typing it works too
    }
  }
  return (
    <Modal title={`Pair ${agentName}`} onClose={onClose}>
      <div className="space-y-4">
        <p>
          Enter this code on the branch computer. It works <strong>once</strong>, for about {mins} minute
          {mins === 1 ? '' : 's'}, and is not shown again.
        </p>
        <p
          className="select-all rounded-lg bg-slate-100 px-4 py-4 text-center font-mono text-3xl font-bold tracking-widest"
          aria-label={`Pairing code ${shown.split('').join(' ')}`}
        >
          {shown}
        </p>
        <ol className="list-decimal space-y-1 pl-5 text-slate-700">
          <li>On the branch computer, run the NKPS Agent installer as an administrator.</li>
          <li>When it asks for the pairing code, type the code above.</li>
          <li>This page will show the agent as Online within a minute or two.</li>
        </ol>
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={() => void copy()}>
            {copied ? 'Copied' : 'Copy code'}
          </Button>
          <Button onClick={onClose}>Done</Button>
        </div>
      </div>
    </Modal>
  );
}

function AddAgent({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: (name: string, code: NewAgent) => void;
}) {
  const { branches } = useBranch();
  const { can } = useAccess();
  const allowed = branches.filter((b) => can('core.agents.manage', b.id));
  const { activeBranchId } = useBranch();
  const [branchId, setBranchId] = useState(
    allowed.find((b) => b.id === activeBranchId)?.id ?? allowed[0]?.id ?? '',
  );
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const qc = useQueryClient();
  const create = useMutation({
    mutationFn: () => createAgent(branchId, name.trim()),
    onSuccess: async (code) => {
      await qc.invalidateQueries({ queryKey: ['agents'] });
      onCreated(name.trim(), code);
    },
    onError: (e) => setError(friendlyError(e)),
  });
  function submit(e: FormEvent) {
    e.preventDefault();
    if (!branchId) return setError('Choose a branch.');
    if (!name.trim()) return setError('Enter a name, for example “Front office”.');
    setError(null);
    create.mutate();
  }
  return (
    <Modal title="Add a local agent" onClose={onClose}>
      <form onSubmit={submit} className="space-y-3">
        {error && <Notice kind="error">{error}</Notice>}
        <Field label="Branch" hint="The computer the agent runs on must be in this branch’s office.">
          <select className={inputCls} value={branchId} onChange={(e) => setBranchId(e.target.value)}>
            {allowed.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Name" hint="Helps you tell agents apart, for example “Front office PC”.">
          <input
            className={inputCls}
            value={name}
            maxLength={80}
            onChange={(e) => setName(e.target.value)}
            required
          />
        </Field>
        <div className="flex justify-end gap-2 pt-2">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" loading={create.isPending}>
            Get pairing code
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function JobsModal({
  agent,
  canManage,
  onClose,
}: {
  agent: AgentOverview;
  canManage: boolean;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ['agent-jobs', agent.id],
    queryFn: () => listAgentJobs(agent.id),
    refetchInterval: 4000,
  });
  const [error, setError] = useState<string | null>(null);
  const cancel = useMutation({
    mutationFn: cancelAgentJob,
    onSuccess: () => qc.invalidateQueries({ queryKey: ['agent-jobs', agent.id] }),
    onError: (e) => setError(friendlyError(e)),
  });
  return (
    <Modal title={`Recent jobs: ${agent.name}`} onClose={onClose} wide>
      {error && <Notice kind="error">{error}</Notice>}
      <DataState
        isLoading={q.isLoading}
        error={q.error}
        isEmpty={q.data?.length === 0}
        emptyText="No jobs yet. Send a test ping to see one here."
        onRetry={() => void q.refetch()}
      >
        <ResponsiveTable
          rows={q.data ?? []}
          rowKey={(j) => j.id}
          columns={[
            {
              header: 'Job',
              mobile: 'title',
              cell: (j) => <span className="font-semibold">{jobTypeLabel(j.type)}</span>,
            },
            {
              header: 'Status',
              cell: (j) => <Badge tone={JOB_STATUS_TONE[j.status]}>{JOB_STATUS_LABEL[j.status]}</Badge>,
            },
            { header: 'Sent', cell: (j) => formatDateTime(j.created_at) },
            {
              header: 'What happened',
              cell: (j) => jobSummary(j) || <span className="text-slate-400">–</span>,
            },
          ]}
          actions={
            canManage
              ? (j) =>
                  canCancelJob(j) && !j.cancel_requested ? (
                    <Button
                      variant="secondary"
                      loading={cancel.isPending}
                      onClick={() => cancel.mutate(j.id)}
                    >
                      Cancel
                    </Button>
                  ) : null
              : undefined
          }
        />
      </DataState>
    </Modal>
  );
}

export function AgentsPage() {
  const { can } = useAccess();
  const { branches } = useBranch();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['agents'], queryFn: listAgents, refetchInterval: REFRESH_MS });
  const [adding, setAdding] = useState(false);
  const [code, setCode] = useState<{ name: string; code: NewAgent } | null>(null);
  const [jobsFor, setJobsFor] = useState<AgentOverview | null>(null);
  const [revoking, setRevoking] = useState<AgentOverview | null>(null);
  const [pinging, setPinging] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<PingOutcome | null>(null);
  const [error, setError] = useState<string | null>(null);

  const branchName = (id: string) => branches.find((b) => b.id === id)?.name ?? '';
  const canManageAny = branches.some((b) => can('core.agents.manage', b.id));
  const refresh = () => qc.invalidateQueries({ queryKey: ['agents'] });

  async function ping(a: AgentOverview) {
    setError(null);
    setOutcome(null);
    setPinging(a.id);
    try {
      const jobId = await sendPing(a.id);
      let job = null;
      for (let i = 0; i < 20; i++) {
        await sleep(i < 4 ? 500 : 1000);
        job = await getAgentJob(jobId);
        if (job && isFinalJobStatus(job.status)) break;
      }
      setOutcome(pingOutcome(job, a.name));
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setPinging(null);
      void refresh();
    }
  }

  const fresh = useMutation({
    mutationFn: (a: AgentOverview) => newPairingCode(a.id).then((c) => ({ name: a.name, code: c })),
    onSuccess: (c) => {
      setCode(c);
      void refresh();
    },
    onError: (e) => setError(friendlyError(e)),
  });
  const revoke = useMutation({
    mutationFn: (a: AgentOverview) => revokeAgent(a.id),
    onSuccess: async () => {
      setRevoking(null);
      await refresh();
    },
    onError: (e) => {
      setRevoking(null);
      setError(friendlyError(e));
    },
  });

  return (
    <RequirePermission permission="core.agents.view">
      <PageHeader
        title="Local agents"
        subtitle="A small program on each branch’s office computer. It connects out to this portal, so nothing on the school network needs opening, and it does jobs such as printing."
        actions={canManageAny && <Button onClick={() => setAdding(true)}>Add agent</Button>}
      />
      {error && <Notice kind="error">{error}</Notice>}
      {outcome && <Notice kind={outcome.tone}>{outcome.text}</Notice>}
      <DataState
        isLoading={q.isLoading}
        error={q.error}
        isEmpty={q.data?.length === 0}
        emptyText="No agents yet. Add one to connect a branch computer."
        onRetry={() => void q.refetch()}
      >
        <ResponsiveTable
          rows={q.data ?? []}
          rowKey={(a) => a.id}
          columns={[
            {
              header: 'Agent',
              mobile: 'title',
              cell: (a) => (
                <span>
                  <span className="font-semibold">{a.name}</span>
                  <span className="block text-sm text-slate-500">{branchName(a.branch_id)}</span>
                </span>
              ),
            },
            {
              header: 'Status',
              cell: (a) => {
                const s = agentState(a);
                return (
                  <span>
                    <Badge tone={STATE_TONE[s]}>{AGENT_STATE_LABEL[s]}</Badge>
                    {s === 'waiting' && (
                      <span className="block text-sm text-slate-500">
                        {a.pairing_expires_at
                          ? `Code works for ${minutesLeft(a.pairing_expires_at)} more min`
                          : 'Code expired'}
                      </span>
                    )}
                  </span>
                );
              },
            },
            { header: 'Version', cell: (a) => a.version ?? <span className="text-slate-400">–</span> },
            {
              header: 'Last seen',
              cell: (a) =>
                a.last_heartbeat_at ? (
                  <span title={formatDateTime(a.last_heartbeat_at)}>{timeAgo(a.last_heartbeat_at)}</span>
                ) : (
                  <span className="text-slate-400">Never</span>
                ),
            },
            { header: 'Computer', cell: (a) => a.hostname ?? <span className="text-slate-400">–</span> },
            {
              header: 'Free disk',
              cell: (a) =>
                a.free_disk_bytes === null ? (
                  <span className="text-slate-400">–</span>
                ) : (
                  formatBytes(a.free_disk_bytes)
                ),
            },
          ]}
          actions={(a) => {
            const manage = can('core.agents.manage', a.branch_id);
            return (
              <div className="flex flex-wrap justify-end gap-2">
                {a.status === 'active' && manage && (
                  <Button variant="secondary" loading={pinging === a.id} onClick={() => void ping(a)}>
                    Send ping
                  </Button>
                )}
                {a.status === 'pending' ? null : (
                  <Button variant="secondary" onClick={() => setJobsFor(a)}>
                    Jobs
                  </Button>
                )}
                {a.status === 'pending' && manage && (
                  <Button variant="secondary" loading={fresh.isPending} onClick={() => fresh.mutate(a)}>
                    New code
                  </Button>
                )}
                {a.status !== 'revoked' && manage && (
                  <Button variant="danger" onClick={() => setRevoking(a)}>
                    Revoke
                  </Button>
                )}
              </div>
            );
          }}
        />
      </DataState>

      {adding && (
        <AddAgent
          onClose={() => setAdding(false)}
          onCreated={(name, c) => {
            setAdding(false);
            setCode({ name, code: c });
          }}
        />
      )}
      {code && <PairingCode agentName={code.name} code={code.code} onClose={() => setCode(null)} />}
      {jobsFor && (
        <JobsModal
          agent={jobsFor}
          canManage={can('core.agents.manage', jobsFor.branch_id)}
          onClose={() => setJobsFor(null)}
        />
      )}
      {revoking && (
        <Modal title={`Revoke ${revoking.name}?`} onClose={() => setRevoking(null)}>
          <div className="space-y-4">
            <p>
              The agent stops working straight away and cannot be paired again. Jobs waiting only for it are
              cancelled. To replace it, add a new agent.
            </p>
            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={() => setRevoking(null)}>
                Keep it
              </Button>
              <Button variant="danger" loading={revoke.isPending} onClick={() => revoke.mutate(revoking)}>
                Revoke agent
              </Button>
            </div>
          </div>
        </Modal>
      )}
    </RequirePermission>
  );
}
