import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { SettingRow } from '@nkps/shared';
import { RequirePermission } from '../../../access/RequirePermission';
import { useAccess } from '../../../access/AccessProvider';
import { friendlyError } from '../../../lib/errors';
import { Button, Card, DataState, Notice, PageHeader, inputCls } from '../../../ui';
import { listSettings, saveSetting } from '../api';

/** Parse what was typed into the JSON value for this setting, or return a plain error message. */
export function parseSettingInput(
  type: SettingRow['value_type'],
  text: string,
): { value: unknown } | { error: string } {
  const t = text.trim();
  if (type === 'number') {
    const n = Number(t);
    return t === '' || Number.isNaN(n) ? { error: 'Enter a number.' } : { value: n };
  }
  if (type === 'boolean') return { value: t === 'true' };
  if (type === 'text') return { value: text };
  try {
    const v = JSON.parse(t);
    if (type === 'list' && !Array.isArray(v)) return { error: 'Enter a list, like [70,85].' };
    return { value: v };
  } catch {
    return { error: 'That is not valid. Check the brackets and quotes.' };
  }
}

const show = (s: SettingRow) =>
  s.value_type === 'text'
    ? String(s.value ?? '')
    : s.value_type === 'number' || s.value_type === 'boolean'
      ? String(s.value)
      : JSON.stringify(s.value);

function SettingEditor({ setting, canEdit }: { setting: SettingRow; canEdit: boolean }) {
  const qc = useQueryClient();
  const [text, setText] = useState(show(setting));
  const [msg, setMsg] = useState<{ kind: 'error' | 'success'; text: string } | null>(null);
  const save = useMutation({
    mutationFn: (value: unknown) => saveSetting(setting.id, value),
    onSuccess: async () => {
      setMsg({ kind: 'success', text: 'Saved.' });
      await qc.invalidateQueries({ queryKey: ['settings'] });
    },
    onError: (e) => setMsg({ kind: 'error', text: friendlyError(e) }),
  });
  const dirty = text !== show(setting);
  function submit() {
    const parsed = parseSettingInput(setting.value_type, text);
    if ('error' in parsed) {
      setMsg({ kind: 'error', text: parsed.error });
      return;
    }
    setMsg(null);
    save.mutate(parsed.value);
  }
  return (
    <div className="grid gap-2 border-t border-slate-100 py-3 first:border-t-0 md:grid-cols-[1fr_minmax(0,18rem)_auto] md:items-start">
      <div>
        <p className="font-mono text-xs font-semibold">{setting.key}</p>
        {setting.description && <p className="text-sm text-slate-600">{setting.description}</p>}
      </div>
      <div>
        {setting.value_type === 'boolean' ? (
          <select
            className={inputCls}
            value={text}
            disabled={!canEdit}
            onChange={(e) => setText(e.target.value)}
            aria-label={setting.key}
          >
            <option value="true">On</option>
            <option value="false">Off</option>
          </select>
        ) : setting.value_type === 'list' || setting.value_type === 'json' ? (
          <textarea
            className={`${inputCls} font-mono`}
            rows={3}
            value={text}
            disabled={!canEdit}
            onChange={(e) => setText(e.target.value)}
            aria-label={setting.key}
          />
        ) : (
          <input
            className={inputCls}
            value={text}
            disabled={!canEdit}
            inputMode={setting.value_type === 'number' ? 'decimal' : undefined}
            onChange={(e) => setText(e.target.value)}
            aria-label={setting.key}
          />
        )}
        {msg && (
          <p className={`mt-1 text-sm ${msg.kind === 'error' ? 'text-red-700' : 'text-green-700'}`}>
            {msg.text}
          </p>
        )}
      </div>
      {canEdit && (
        <Button onClick={submit} disabled={!dirty} loading={save.isPending}>
          Save
        </Button>
      )}
    </div>
  );
}

export function SettingsPage() {
  const { can } = useAccess();
  const q = useQuery({ queryKey: ['settings'], queryFn: listSettings });
  const groups = [...new Set((q.data ?? []).map((s) => s.group_name))];
  return (
    <RequirePermission permission="core.settings.manage">
      <PageHeader title="Settings" subtitle="School-wide values. Nothing here is hard-coded in the app." />
      <div className="mb-4">
        <Notice kind="info">
          Sizes are in bytes (5242880 is 5 MB). Branch-specific overrides can be added later by a developer;
          this screen edits the school-wide default.
        </Notice>
      </div>
      <DataState
        isLoading={q.isLoading}
        error={q.error}
        isEmpty={q.data?.length === 0}
        onRetry={() => void q.refetch()}
      >
        <div className="space-y-4">
          {groups.map((g) => (
            <Card key={g}>
              <h2 className="mb-1 font-semibold capitalize">{g}</h2>
              {q.data
                ?.filter((s) => s.group_name === g)
                .map((s) => (
                  <SettingEditor
                    key={`${s.id}-${show(s)}`}
                    setting={s}
                    canEdit={can('core.settings.manage')}
                  />
                ))}
            </Card>
          ))}
        </div>
      </DataState>
    </RequirePermission>
  );
}
