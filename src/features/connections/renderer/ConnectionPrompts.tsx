import { useRef, useState, type FormEvent } from 'react';
import { CircleAlert, Loader2 } from 'lucide-react';
import { Button, Checkbox, Dialog, DialogClose, DialogContent, Input } from '@shared/ui';
import { profileAddress } from '../contracts';
import { useConnectionsStore } from './connectionsStore';

/** Asks for a password when connecting a profile that has none saved (and none in this session). */
export function PasswordPromptDialog() {
  const prompt = useConnectionsStore((s) => s.passwordPrompt);
  const close = useConnectionsStore((s) => s.closePasswordPrompt);
  const profile = useConnectionsStore((s) =>
    s.passwordPrompt ? s.profiles.find((p) => p.id === s.passwordPrompt?.profileId) : undefined,
  );
  return (
    <Dialog open={Boolean(prompt && profile)} onOpenChange={(open) => (open ? undefined : close())}>
      {prompt && profile ? (
        <PasswordPrompt
          key={prompt.profileId}
          name={profile.name}
          detail={`${profile.username} on ${profileAddress(profile)}`}
          initialRemember={profile.rememberPassword}
        />
      ) : null}
    </Dialog>
  );
}

function PasswordPrompt({ name, detail, initialRemember }: { name: string; detail: string; initialRemember: boolean }) {
  const prompt = useConnectionsStore((s) => s.passwordPrompt);
  const submit = useConnectionsStore((s) => s.submitPassword);
  const [password, setPassword] = useState('');
  const [remember, setRemember] = useState(initialRemember);
  const ref = useRef<HTMLInputElement>(null);
  const busy = prompt?.busy ?? false;

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!busy) void submit(password, remember);
  };

  return (
    <DialogContent
      title={`Connect to ${name}`}
      width={400}
      data-testid="password-prompt"
      onOpenAutoFocus={(e) => {
        e.preventDefault();
        ref.current?.focus();
      }}
      footer={
        <>
          <DialogClose asChild>
            <Button variant="ghost">Cancel</Button>
          </DialogClose>
          <Button variant="primary" type="submit" form="password-prompt-form" disabled={busy}>
            {busy ? <Loader2 size={14} strokeWidth={1.75} className="animate-spin" /> : null}
            Connect
          </Button>
        </>
      }
    >
      <form id="password-prompt-form" onSubmit={onSubmit} className="flex flex-col gap-2.5">
        <p className="truncate text-sm text-secondary">{detail}</p>
        <Input
          ref={ref}
          type="password"
          aria-label="Password"
          placeholder="Password"
          autoComplete="current-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
        <label className="inline-flex items-center gap-2 text-sm text-primary">
          <Checkbox checked={remember} onCheckedChange={(v) => setRemember(v === true)} />
          Remember password
        </label>
        {prompt?.error ? (
          <div className="flex items-start gap-2 text-sm text-error" role="alert">
            <CircleAlert size={14} strokeWidth={1.75} className="mt-px shrink-0" />
            <span className="select-text">{prompt.error.message}</span>
          </div>
        ) : null}
      </form>
    </DialogContent>
  );
}

/** Confirms removing a profile (also deletes its saved password and closes its sessions). */
export function RemoveConnectionDialog() {
  const targetId = useConnectionsStore((s) => s.removeTargetId);
  const profile = useConnectionsStore((s) => s.profiles.find((p) => p.id === s.removeTargetId));
  const cancel = useConnectionsStore((s) => s.cancelRemove);
  const confirm = useConnectionsStore((s) => s.confirmRemove);
  const cancelRef = useRef<HTMLButtonElement>(null);
  return (
    <Dialog open={Boolean(targetId && profile)} onOpenChange={(open) => (open ? undefined : cancel())}>
      {profile ? (
        <DialogContent
          title="Remove connection"
          width={400}
          data-testid="remove-connection"
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            cancelRef.current?.focus();
          }}
          footer={
            <>
              <Button ref={cancelRef} variant="ghost" onClick={cancel}>
                Cancel
              </Button>
              <Button variant="danger" onClick={() => void confirm()}>
                Remove
              </Button>
            </>
          }
        >
          <p className="text-sm text-primary">
            Remove “{profile.name}”?{' '}
            <span className="text-secondary">
              Its saved password is deleted and any open sessions to this server are closed.
            </span>
          </p>
        </DialogContent>
      ) : null}
    </Dialog>
  );
}
