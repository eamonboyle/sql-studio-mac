import { useState } from 'react';
import { Monitor, Moon, Sun } from 'lucide-react';
import { Input, Kbd, SegmentedControl } from '@shared/ui';
import { SETTING_LIMITS, ZOOM_STEPS, type Settings } from '../../contracts';
import { CUSTOM_FONT_ID, EDITOR_FONT_PRESETS, presetForStack } from '../fonts';
import { useSettingsStore } from '../settingsStore';
import { Group, Row, SelectField, Stepper } from '../controls';

const ZOOM_OPTIONS = ZOOM_STEPS.map((z) => ({ value: String(z), label: `${Math.round(z * 100)}%` }));

function EditorFont() {
  const family = useSettingsStore((s) => s.settings.editorFontFamily);
  const update = useSettingsStore((s) => s.update);
  const preset = presetForStack(family);
  const [custom, setCustom] = useState(!preset);
  const [text, setText] = useState(family);
  const selected = custom ? CUSTOM_FONT_ID : (preset?.id ?? CUSTOM_FONT_ID);

  const commitCustom = () => {
    const next = text.trim();
    if (next && next.length <= 300 && next !== family) void update({ editorFontFamily: next });
    else setText(family);
  };

  return (
    <Row label="Editor font" hint="Used in the query editor, definitions and the value inspector." stacked={custom}>
      <div className="flex flex-col items-end gap-1.5">
        <SelectField
          ariaLabel="Editor font"
          width={190}
          value={selected}
          options={[
            ...EDITOR_FONT_PRESETS.map((p) => ({ value: p.id, label: p.label })),
            { value: CUSTOM_FONT_ID, label: 'Custom…' },
          ]}
          onChange={(id) => {
            const next = EDITOR_FONT_PRESETS.find((p) => p.id === id);
            if (next) {
              setCustom(false);
              void update({ editorFontFamily: next.stack });
            } else {
              setCustom(true);
              setText(family);
            }
          }}
        />
        {custom ? (
          <Input
            aria-label="Custom editor font family"
            placeholder='"Fira Code", monospace'
            className="w-72 font-mono text-xs"
            value={text}
            onChange={(e) => setText(e.target.value)}
            onBlur={commitCustom}
            onKeyDown={(e) => {
              if (e.key === 'Enter') commitCustom();
            }}
          />
        ) : null}
      </div>
    </Row>
  );
}

export function AppearanceSection() {
  const s = useSettingsStore((st) => st.settings);
  const update = useSettingsStore((st) => st.update);
  const themeOption = (value: Settings['theme'], label: string, Icon: typeof Sun) => ({
    value,
    label: (
      <>
        <Icon size={14} strokeWidth={1.75} />
        {label}
      </>
    ),
  });

  return (
    <>
      <Group>
        <Row label="Theme">
          <SegmentedControl<Settings['theme']>
            ariaLabel="Theme"
            value={s.theme}
            onChange={(theme) => void update({ theme })}
            options={[
              themeOption('system', 'System', Monitor),
              themeOption('dark', 'Dark', Moon),
              themeOption('light', 'Light', Sun),
            ]}
          />
        </Row>
        <Row label="Application zoom" hint="Scales the whole interface. Also available as View > Zoom In / Out.">
          <SelectField
            ariaLabel="Application zoom"
            width={96}
            value={String(s.appZoom)}
            options={
              ZOOM_OPTIONS.some((o) => o.value === String(s.appZoom))
                ? ZOOM_OPTIONS
                : [...ZOOM_OPTIONS, { value: String(s.appZoom), label: `${Math.round(s.appZoom * 100)}%` }]
            }
            onChange={(value) => void update({ appZoom: Number(value) })}
          />
        </Row>
      </Group>
      <Group title="Editor">
        <EditorFont />
        <Row
          label="Editor font size"
          hint={
            <>
              In the editor: <Kbd shortcut="CmdOrCtrl+Alt+=" className="text-xs text-secondary" /> larger,{' '}
              <Kbd shortcut="CmdOrCtrl+Alt+-" className="text-xs text-secondary" /> smaller,{' '}
              <Kbd shortcut="CmdOrCtrl+Alt+0" className="text-xs text-secondary" /> reset.
            </>
          }
        >
          <Stepper
            ariaLabel="Editor font size"
            value={s.editorFontSize}
            min={SETTING_LIMITS.editorFontSize.min}
            max={SETTING_LIMITS.editorFontSize.max}
            suffix="px"
            onChange={(editorFontSize) => void update({ editorFontSize })}
          />
        </Row>
      </Group>
      <Group title="Results">
        <Row label="Grid density" hint="Row height in the results grid.">
          <SegmentedControl<Settings['gridDensity']>
            ariaLabel="Grid density"
            value={s.gridDensity}
            onChange={(gridDensity) => void update({ gridDensity })}
            options={[
              { value: 'compact', label: 'Compact' },
              { value: 'comfortable', label: 'Comfortable' },
            ]}
          />
        </Row>
      </Group>
    </>
  );
}
