import { useState } from 'react';
import { Button, Switch } from '@shared/ui';
import { HISTORY_LIMIT_OPTIONS } from '../../contracts';
import { useSettingsStore } from '../settingsStore';
import { ConfirmDialog, Group, Row, SelectField } from '../controls';

export interface PrivacyActions {
  /** Deletes every query-history entry. */
  clearHistory(): Promise<void>;
  /** Deletes every saved password. */
  forgetAllPasswords(): Promise<unknown>;
  /** Connections that currently have a saved password. */
  savedPasswordCount: number;
}

export function PrivacySection({ actions }: { actions: PrivacyActions }) {
  const s = useSettingsStore((st) => st.settings);
  const update = useSettingsStore((st) => st.update);
  const [confirm, setConfirm] = useState<'history' | 'passwords' | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const limitOptions = HISTORY_LIMIT_OPTIONS.includes(s.historyLimit as (typeof HISTORY_LIMIT_OPTIONS)[number])
    ? [...HISTORY_LIMIT_OPTIONS]
    : [...HISTORY_LIMIT_OPTIONS, s.historyLimit].sort((a, b) => a - b);
  const count = actions.savedPasswordCount;

  return (
    <>
      <Group title="Query history">
        <Row
          label="Keep query history"
          hint="Off by default. SQL text can contain confidential data. When on, the SQL you run is stored in plain text only on this Mac."
        >
          <Switch
            aria-label="Keep query history"
            checked={s.historyEnabled}
            onCheckedChange={(historyEnabled) => void update({ historyEnabled })}
          />
        </Row>
        <Row label="History retention" hint="Oldest entries are removed beyond this many.">
          <SelectField
            ariaLabel="History retention"
            width={120}
            value={String(s.historyLimit)}
            options={limitOptions.map((n) => ({ value: String(n), label: `${n.toLocaleString('en-US')} entries` }))}
            onChange={(v) => void update({ historyLimit: Number(v) })}
          />
        </Row>
        <Row label="Clear query history" hint="Deletes every entry. This cannot be undone.">
          <Button onClick={() => setConfirm('history')}>Clear history…</Button>
        </Row>
      </Group>
      <Group title="Saved passwords">
        <Row
          label="Forget all saved passwords"
          hint={
            count === 0
              ? 'No passwords are saved. Saved passwords are encrypted with the macOS Keychain.'
              : `${count} ${count === 1 ? 'connection has' : 'connections have'} a saved password. You will be asked again the next time you connect.`
          }
        >
          <Button disabled={count === 0} onClick={() => setConfirm('passwords')}>
            Forget passwords…
          </Button>
        </Row>
      </Group>
      <Group title="Unsaved queries">
        <Row
          label="Restore unsaved query text on restart"
          hint="Off by default. When on, text in untitled or modified tabs is written to disk so it can be restored, which may include confidential data. When off, you are asked before quitting with unsaved changes."
        >
          <Switch
            aria-label="Restore unsaved query text on restart"
            checked={s.restoreUnsavedText}
            onCheckedChange={(restoreUnsavedText) => void update({ restoreUnsavedText })}
          />
        </Row>
      </Group>
      {done ? (
        <p role="status" className="pt-1 text-xs text-success" data-testid="privacy-done">
          {done}
        </p>
      ) : null}

      <ConfirmDialog
        open={confirm === 'history'}
        onOpenChange={(open) => !open && setConfirm(null)}
        title="Clear query history?"
        body="Every saved query is deleted from this Mac. This cannot be undone."
        confirmLabel="Clear history"
        testId="confirm-clear-history"
        onConfirm={async () => {
          await actions.clearHistory();
          setDone('Query history cleared.');
        }}
      />
      <ConfirmDialog
        open={confirm === 'passwords'}
        onOpenChange={(open) => !open && setConfirm(null)}
        title="Forget all saved passwords?"
        body="Saved passwords are deleted from the Keychain-encrypted store. Connections stay, and open sessions keep working until they disconnect."
        confirmLabel="Forget passwords"
        testId="confirm-forget-passwords"
        onConfirm={async () => {
          await actions.forgetAllPasswords();
          setDone('Saved passwords forgotten.');
        }}
      />
    </>
  );
}
