import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { AlertTriangle, CheckCircle2, ChevronRight, CircleAlert, Loader2 } from 'lucide-react';
import { envColor } from '@shared/environment';
import { formatDuration } from '@shared/format';
import type { AppError } from '@shared/types';
import {
  Button,
  Checkbox,
  Dialog,
  DialogContent,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Switch,
  cn,
} from '@shared/ui';
import type { ConnectionProfileView, ConnectionTestResult } from '../contracts';
import { useConnectionsStore, toAppError } from './connectionsStore';
import { PasswordPromptDialog, RemoveConnectionDialog } from './ConnectionPrompts';
import { useSettingsStore } from '@features/settings/renderer';
import { EnvironmentPicker, FieldRow, GroupDivider } from './fields';
import {
  ADVANCED_FIELDS,
  emptyForm,
  formFromProfile,
  formToDraft,
  type ConnectionForm,
  type FormErrors,
  type FormField,
} from './form';

type Activity =
  | { kind: 'idle' }
  | { kind: 'busy'; action: 'test' | 'save' | 'connect' }
  | { kind: 'tested'; result: ConnectionTestResult }
  | { kind: 'failed'; error: AppError };

const FORM_ID = 'connection-form';
const TARGET_FIELDS: readonly FormField[] = ['server', 'port', 'instanceName', 'authType', 'domain', 'username'];
/** Editing one of these makes a shown test result stale. */
const LOGIN_FIELDS = new Set<FormField>([
  'server',
  'port',
  'instanceName',
  'authType',
  'domain',
  'username',
  'password',
  'defaultDatabase',
  'encrypt',
  'trustServerCertificate',
  'connectTimeoutSec',
]);

/** Every connections dialog. Mounted once by the App shell. */
export function ConnectionDialog() {
  return (
    <>
      <ConnectionEditorDialog />
      <PasswordPromptDialog />
      <RemoveConnectionDialog />
    </>
  );
}

/** New/edit connection dialog. */
function ConnectionEditorDialog() {
  const dialog = useConnectionsStore((s) => s.dialog);
  const setDialogOpen = useConnectionsStore((s) => s.setDialogOpen);
  const editing = useConnectionsStore((s) =>
    s.dialog.editingId ? s.profiles.find((p) => p.id === s.dialog.editingId) : undefined,
  );
  return (
    <Dialog open={dialog.open} onOpenChange={setDialogOpen}>
      {dialog.open ? <ConnectionEditor key={dialog.session} initial={editing} /> : null}
    </Dialog>
  );
}

function ConnectionEditor({ initial }: { initial?: ConnectionProfileView }) {
  const save = useConnectionsStore((s) => s.save);
  const test = useConnectionsStore((s) => s.test);
  const connect = useConnectionsStore((s) => s.connect);
  const setEditingId = useConnectionsStore((s) => s.setEditingId);
  const setDialogOpen = useConnectionsStore((s) => s.setDialogOpen);
  // Profile id once saved (edit mode, or after the first Save/Connect of a new profile).
  const [profileId, setProfileId] = useState(initial?.id);
  const [hasSavedPassword, setHasSavedPassword] = useState(initial?.hasSavedPassword ?? false);
  const [initialForm] = useState<ConnectionForm>(() =>
    initial ? formFromProfile(initial) : emptyForm(useSettingsStore.getState().settings),
  );
  const [form, setForm] = useState<ConnectionForm>(initialForm);
  const [errors, setErrors] = useState<FormErrors>({});
  const [submitted, setSubmitted] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [activity, setActivity] = useState<Activity>({ kind: 'idle' });
  const nameRef = useRef<HTMLInputElement>(null);
  const uid = useId();
  const id = (f: FormField) => `${uid}-${f}`;
  const busy = activity.kind === 'busy';
  const isNew = !initial;
  // Save/Connect can finish after this dialog was cancelled and another one opened: leave that one alone.
  const [session] = useState(() => useConnectionsStore.getState().dialog.session);
  const isCurrent = () => {
    const d = useConnectionsStore.getState().dialog;
    return d.open && d.session === session;
  };
  const close = () => {
    if (isCurrent()) setDialogOpen(false);
  };

  const update = <K extends FormField>(field: K, value: ConnectionForm[K]) => {
    const next = { ...form, [field]: value };
    setForm(next);
    if (submitted) {
      const r = formToDraft(next, profileId);
      setErrors(r.ok ? {} : r.errors);
    }
    if ((activity.kind === 'tested' || activity.kind === 'failed') && LOGIN_FIELDS.has(field)) {
      setActivity({ kind: 'idle' });
    }
  };

  const validate = () => {
    setSubmitted(true);
    const r = formToDraft(form, profileId);
    if (!r.ok) {
      setErrors(r.errors);
      if (ADVANCED_FIELDS.some((f) => r.errors[f])) setAdvancedOpen(true);
      return undefined;
    }
    setErrors({});
    return r.draft;
  };

  const passwordToStore = () => (form.rememberPassword && form.password ? form.password : undefined);

  const persist = async () => {
    const draft = validate();
    if (!draft) return undefined;
    const view = await save(draft, passwordToStore());
    setProfileId(view.id);
    if (isCurrent()) setEditingId(view.id);
    setHasSavedPassword(view.hasSavedPassword);
    return view;
  };

  const run = async (action: 'test' | 'save' | 'connect') => {
    if (busy) return;
    if (action === 'test') {
      const draft = validate();
      if (!draft) return;
      setActivity({ kind: 'busy', action });
      try {
        setActivity({ kind: 'tested', result: await test(draft, form.password) });
      } catch (err) {
        setActivity({ kind: 'failed', error: toAppError(err) });
      }
      return;
    }
    if (!validate()) return;
    setActivity({ kind: 'busy', action });
    try {
      const view = await persist();
      if (!view) return setActivity({ kind: 'idle' });
      if (action === 'save') return close();
      const status = await connect(view.id, { password: form.password || undefined });
      if (status?.state === 'error' && status.error) return setActivity({ kind: 'failed', error: status.error });
      close();
    } catch (err) {
      setActivity({ kind: 'failed', error: toAppError(err) });
    }
  };

  const primary: 'save' | 'connect' = isNew ? 'connect' : 'save';
  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    void run(primary);
  };

  const fieldProps = (f: FormField) => ({
    id: id(f),
    'aria-invalid': errors[f] ? true : undefined,
    'aria-describedby': errors[f] ? `${id(f)}-error` : undefined,
  });
  const text = (f: Exclude<FormField, 'environment' | 'authType' | BooleanFields>) => ({
    ...fieldProps(f),
    value: form[f],
    onChange: (e: { target: { value: string } }) => update(f, e.target.value),
  });

  const rail = envColor(form.environment, form.environmentColor);
  // The main process drops a saved password whose server/login changed or whose TLS got weaker; say so before saving.
  const tlsWeakened =
    (initialForm.encrypt && !form.encrypt) || (!initialForm.trustServerCertificate && form.trustServerCertificate);
  const retargeted = hasSavedPassword && (tlsWeakened || TARGET_FIELDS.some((f) => form[f] !== initialForm[f]));
  const passwordPlaceholder = retargeted
    ? 'Enter the password'
    : hasSavedPassword
      ? 'Saved — leave blank to keep'
      : isNew
        ? ''
        : 'Not saved';

  return (
    <DialogContent
      title={isNew ? 'New connection' : 'Edit connection'}
      width={560}
      className="overflow-hidden"
      data-testid="connection-dialog"
      onOpenAutoFocus={(e) => {
        e.preventDefault();
        nameRef.current?.focus();
      }}
      footer={
        <>
          <Button onClick={() => void run('test')} disabled={busy} data-testid="connection-test">
            {activity.kind === 'busy' && activity.action === 'test' ? <Spinner /> : null}
            Test connection
          </Button>
          <div className="flex-1" />
          <Button variant="ghost" onClick={() => setDialogOpen(false)}>
            Cancel
          </Button>
          <Button
            variant={primary === 'save' ? 'primary' : 'default'}
            type={primary === 'save' ? 'submit' : 'button'}
            form={primary === 'save' ? FORM_ID : undefined}
            onClick={primary === 'save' ? undefined : () => void run('save')}
            disabled={busy}
          >
            {activity.kind === 'busy' && activity.action === 'save' ? <Spinner /> : null}
            Save
          </Button>
          <Button
            variant={primary === 'connect' ? 'primary' : 'default'}
            type={primary === 'connect' ? 'submit' : 'button'}
            form={primary === 'connect' ? FORM_ID : undefined}
            onClick={primary === 'connect' ? undefined : () => void run('connect')}
            disabled={busy}
          >
            {activity.kind === 'busy' && activity.action === 'connect' ? <Spinner /> : null}
            Connect
          </Button>
        </>
      }
    >
      <div
        aria-hidden
        className="absolute inset-y-0 left-0 w-0.5 transition-colors duration-(--duration-base)"
        style={{ background: rail }}
        data-testid="connection-dialog-rail"
      />
      <form id={FORM_ID} onSubmit={onSubmit} noValidate className="grid grid-cols-[104px_1fr] gap-x-3 gap-y-2">
        <FieldRow label="Name" htmlFor={id('name')} error={errors.name}>
          <Input ref={nameRef} placeholder="e.g. Orders (staging)" {...text('name')} />
        </FieldRow>
        <FieldRow label="Environment" error={errors.environmentColor}>
          <div className="flex items-center gap-2">
            <EnvironmentPicker
              value={form.environment}
              customColor={form.environmentColor}
              onChange={(kind) => update('environment', kind)}
            />
            {form.environment === 'custom' ? (
              <label className="relative inline-flex size-6 shrink-0 cursor-pointer overflow-hidden rounded-control border border-default">
                <span className="sr-only">Custom color</span>
                <span aria-hidden className="absolute inset-0.5 rounded-[2px]" style={{ background: rail }} />
                <input
                  type="color"
                  aria-label="Custom environment color"
                  className="absolute inset-0 cursor-pointer opacity-0"
                  value={form.environmentColor}
                  onChange={(e) => update('environmentColor', e.target.value)}
                />
              </label>
            ) : null}
          </div>
        </FieldRow>

        <GroupDivider />

        <FieldRow label="Server" htmlFor={id('server')} error={errors.server ?? errors.port}>
          <div className="flex items-center gap-2">
            <Input placeholder="Host name or IP address" {...text('server')} />
            <label htmlFor={id('port')} className="text-sm text-secondary">
              Port
            </label>
            <Input className="w-16 shrink-0 tabular-nums" inputMode="numeric" placeholder="1433" {...text('port')} />
          </div>
        </FieldRow>
        <FieldRow
          label="Authentication"
          htmlFor={id('authType')}
          hint={
            form.authType === 'ntlm' ? (
              <span className="flex gap-1.5">
                <AlertTriangle size={14} strokeWidth={1.75} className="mt-0.5 shrink-0 text-warning" />
                <span>
                  Experimental. Sends a domain username and password over NTLM. This is not integrated Windows
                  authentication (Kerberos/SSPI) and hasn&apos;t been verified against a domain server yet.
                </span>
              </span>
            ) : undefined
          }
        >
          <Select value={form.authType} onValueChange={(v) => update('authType', v as ConnectionForm['authType'])}>
            <SelectTrigger id={id('authType')} className="w-full" aria-label="Authentication">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="sql">SQL Server authentication</SelectItem>
              <SelectItem value="ntlm">Windows (NTLM) credentials</SelectItem>
            </SelectContent>
          </Select>
        </FieldRow>
        {form.authType === 'ntlm' ? (
          <FieldRow label="Domain" htmlFor={id('domain')} error={errors.domain}>
            <Input placeholder="CORP" {...text('domain')} />
          </FieldRow>
        ) : null}
        <FieldRow label="Username" htmlFor={id('username')} error={errors.username}>
          <Input autoComplete="off" {...text('username')} />
        </FieldRow>
        <FieldRow
          label="Password"
          htmlFor={id('password')}
          hint={
            retargeted && !form.password ? (
              <span className="text-warning">
                The saved password only works for the original server and login, and not with weaker encryption.
              </span>
            ) : undefined
          }
        >
          <Input type="password" autoComplete="new-password" placeholder={passwordPlaceholder} {...text('password')} />
        </FieldRow>
        <FieldRow
          align="start"
          hint={
            form.rememberPassword
              ? 'Stored encrypted with the macOS Keychain, never as plain text.'
              : hasSavedPassword
                ? 'The saved password will be deleted when you save.'
                : "You'll be asked for the password each time you connect."
          }
        >
          <label className="inline-flex items-center gap-2 text-sm text-primary">
            <Checkbox
              id={id('rememberPassword')}
              checked={form.rememberPassword}
              onCheckedChange={(v) => update('rememberPassword', v === true)}
            />
            Remember password
          </label>
        </FieldRow>
        <FieldRow label="Database" htmlFor={id('defaultDatabase')} error={errors.defaultDatabase}>
          <Input placeholder="Login default" {...text('defaultDatabase')} />
        </FieldRow>

        <div className="col-span-2 -mx-1 mt-1">
          <button
            type="button"
            aria-expanded={advancedOpen}
            onClick={() => setAdvancedOpen((o) => !o)}
            className="inline-flex h-6 items-center gap-1 rounded-control px-1 text-sm text-secondary outline-none hover:text-primary focus-visible:outline-1 focus-visible:outline-focus"
          >
            <ChevronRight
              size={14}
              strokeWidth={1.75}
              className={cn('transition-transform duration-(--duration-base)', advancedOpen && 'rotate-90')}
            />
            Advanced
          </button>
        </div>

        {advancedOpen ? (
          <>
            <FieldRow
              label="Instance"
              htmlFor={id('instanceName')}
              error={errors.instanceName}
              hint={
                form.instanceName && form.port.trim() ? (
                  <span className="text-warning">Port is set, so the instance name is ignored.</span>
                ) : (
                  'Used only when Port is empty. Needs SQL Server Browser (UDP 1434) — prefer the TCP port.'
                )
              }
            >
              <Input placeholder="e.g. SQLEXPRESS" {...text('instanceName')} />
            </FieldRow>
            <FieldRow label="Encryption" align="start">
              <ToggleLine
                id={id('encrypt')}
                checked={form.encrypt}
                onChange={(v) => update('encrypt', v)}
                label="Encrypt connection"
              />
            </FieldRow>
            <FieldRow
              align="start"
              hint={
                form.trustServerCertificate ? (
                  <span className="flex gap-1.5 text-warning">
                    <AlertTriangle size={14} strokeWidth={1.75} className="mt-0.5 shrink-0" />
                    Certificate checks are off. Use only for development servers you trust.
                  </span>
                ) : (
                  'Off: the server needs a certificate this Mac trusts.'
                )
              }
            >
              <ToggleLine
                id={id('trustServerCertificate')}
                checked={form.trustServerCertificate}
                onChange={(v) => update('trustServerCertificate', v)}
                label="Trust server certificate"
              />
            </FieldRow>
            <FieldRow label="Connect timeout" htmlFor={id('connectTimeoutSec')} error={errors.connectTimeoutSec}>
              <Seconds>
                <Input className="w-16 tabular-nums" inputMode="numeric" {...text('connectTimeoutSec')} />
              </Seconds>
            </FieldRow>
            <FieldRow label="Query timeout" htmlFor={id('queryTimeoutSec')} error={errors.queryTimeoutSec}>
              <Seconds note="Use 0 for no timeout.">
                <Input className="w-16 tabular-nums" inputMode="numeric" {...text('queryTimeoutSec')} />
              </Seconds>
            </FieldRow>
            <FieldRow label="History" align="start" hint="Applies when query history is turned on in Settings.">
              <ToggleLine
                id={id('historyEnabled')}
                checked={form.historyEnabled}
                onChange={(v) => update('historyEnabled', v)}
                label="Record queries run on this connection"
              />
            </FieldRow>
          </>
        ) : null}
      </form>
      <ResultRow activity={activity} />
    </DialogContent>
  );
}

type BooleanFields = 'rememberPassword' | 'encrypt' | 'trustServerCertificate' | 'historyEnabled';

function ToggleLine({
  id,
  checked,
  onChange,
  label,
}: {
  id: string;
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
}) {
  return (
    <label htmlFor={id} className="inline-flex h-6 items-center gap-2 text-sm text-primary">
      <Switch id={id} checked={checked} onCheckedChange={onChange} />
      {label}
    </label>
  );
}

function Seconds({ children, note }: { children: ReactNode; note?: string }) {
  return (
    <div className="flex items-center gap-2 text-sm text-secondary">
      {children}
      <span>seconds</span>
      {note ? <span className="ml-2 text-tertiary">{note}</span> : null}
    </div>
  );
}

function Spinner() {
  return <Loader2 size={14} strokeWidth={1.75} className="animate-spin" />;
}

/** Inline outcome of Test / Save / Connect, scrolled into view when it changes. */
function ResultRow({ activity }: { activity: Activity }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.scrollIntoView({ block: 'nearest' });
  }, [activity]);
  return (
    <div ref={ref} className="scroll-mb-3">
      <ResultContent activity={activity} />
    </div>
  );
}

function ResultContent({ activity }: { activity: Activity }) {
  if (activity.kind === 'idle') return null;
  if (activity.kind === 'busy') {
    const label = { test: 'Testing connection…', save: 'Saving…', connect: 'Connecting…' }[activity.action];
    return (
      <div className="mt-3 flex items-center gap-2 text-sm text-secondary" data-testid="connection-result">
        <Spinner />
        {label}
      </div>
    );
  }
  const error = activity.kind === 'failed' ? activity.error : activity.result.ok ? undefined : activity.result.error;
  if (activity.kind === 'tested' && activity.result.ok) {
    const { serverVersion, serverInfo, durationMs } = activity.result;
    return (
      <div
        className="mt-3 flex items-start gap-2 rounded-control border border-subtle bg-input px-2.5 py-2 text-sm"
        data-testid="connection-result"
        data-state="success"
        role="status"
      >
        <CheckCircle2 size={14} strokeWidth={1.75} className="mt-px shrink-0 text-success" />
        <div className="min-w-0">
          <div className="text-primary">Connection succeeded</div>
          <dl className="mt-0.5 grid grid-cols-[auto_1fr] gap-x-3 text-xs tabular-nums">
            {serverVersion ? (
              <>
                <dt className="text-tertiary">Server</dt>
                <dd className="truncate text-secondary">{serverVersion}</dd>
              </>
            ) : null}
            {serverInfo?.edition ? (
              <>
                <dt className="text-tertiary">Edition</dt>
                <dd className="truncate text-secondary">{serverInfo.edition}</dd>
              </>
            ) : null}
            <dt className="text-tertiary">Response</dt>
            <dd className="text-secondary">{formatDuration(durationMs)}</dd>
          </dl>
        </div>
      </div>
    );
  }
  return (
    <div
      className="mt-3 flex items-start gap-2 rounded-control border border-subtle bg-error-soft px-2.5 py-2 text-sm"
      data-testid="connection-result"
      data-state="error"
      role="alert"
    >
      <CircleAlert size={14} strokeWidth={1.75} className="mt-px shrink-0 text-error" />
      <div className="min-w-0 select-text">
        <div className="text-primary">{error?.message ?? 'The connection failed.'}</div>
        {error?.number !== undefined ? (
          <div className="mt-0.5 text-xs text-secondary tabular-nums">
            SQL Server error {error.number}
            {error.state !== undefined ? `, state ${error.state}` : ''}
          </div>
        ) : null}
      </div>
    </div>
  );
}
