import { useState, type ComponentType } from 'react';
import { Database, Info, Lock, SlidersHorizontal } from 'lucide-react';
import { Dialog, DialogContent, cn } from '@shared/ui';
import { AboutSection } from './sections/AboutSection';
import { AppearanceSection } from './sections/AppearanceSection';
import { PrivacySection, type PrivacyActions } from './sections/PrivacySection';
import { SqlSection } from './sections/SqlSection';
import { useSettingsStore } from './settingsStore';

type SectionId = 'appearance' | 'sql' | 'privacy' | 'about';

const SECTIONS: Array<{ id: SectionId; label: string; Icon: ComponentType<{ size?: number; strokeWidth?: number }> }> =
  [
    { id: 'appearance', label: 'Appearance', Icon: SlidersHorizontal },
    { id: 'sql', label: 'SQL', Icon: Database },
    { id: 'privacy', label: 'Privacy', Icon: Lock },
    { id: 'about', label: 'About', Icon: Info },
  ];

/**
 * Settings dialog: section list on the left, pane on the right. Every control applies and persists
 * immediately through the settings store. Actions that touch other features (clear history, forget
 * passwords) are injected by the app shell so this feature does not depend on them.
 */
export function SettingsDialog({ privacy }: { privacy: PrivacyActions }) {
  const open = useSettingsStore((s) => s.dialogOpen);
  const setOpen = useSettingsStore((s) => s.setDialogOpen);
  const [section, setSection] = useState<SectionId>('appearance');
  const current = SECTIONS.find((s) => s.id === section) ?? SECTIONS[0]!;

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent
        title="Settings"
        width={720}
        data-testid="settings-dialog"
        className="top-[8%] h-[520px] max-h-[88vh]"
        bodyClassName="flex overflow-hidden p-0"
      >
        <nav
          aria-label="Settings sections"
          className="flex w-44 shrink-0 flex-col border-r border-subtle bg-sidebar p-2"
        >
          <ul className="flex flex-col gap-0.5">
            {SECTIONS.map(({ id, label, Icon }) => (
              <li key={id}>
                <button
                  type="button"
                  aria-current={id === section ? 'page' : undefined}
                  data-testid={`settings-nav-${id}`}
                  onClick={() => setSection(id)}
                  className={cn(
                    'flex h-7 w-full items-center gap-2 rounded-control px-2 text-sm outline-none',
                    'focus-visible:outline-1 focus-visible:-outline-offset-1 focus-visible:outline-focus',
                    id === section ? 'bg-hover text-primary' : 'text-secondary hover:bg-hover hover:text-primary',
                  )}
                >
                  <Icon size={14} strokeWidth={1.75} />
                  {label}
                </button>
              </li>
            ))}
          </ul>
          <p className="mt-auto px-2 pb-1 text-xs text-tertiary">Changes are saved automatically.</p>
        </nav>
        <div className="min-w-0 flex-1 overflow-y-auto px-5 py-4" data-testid={`settings-pane-${section}`}>
          <h2 className="pb-2 text-md font-semibold">{current.label}</h2>
          {section === 'appearance' ? <AppearanceSection /> : null}
          {section === 'sql' ? <SqlSection /> : null}
          {section === 'privacy' ? <PrivacySection actions={privacy} /> : null}
          {section === 'about' ? <AboutSection /> : null}
        </div>
      </DialogContent>
    </Dialog>
  );
}
