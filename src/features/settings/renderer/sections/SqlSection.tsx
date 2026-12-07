import { SegmentedControl, Switch } from '@shared/ui';
import { SETTING_LIMITS, type Settings } from '../../contracts';
import { useSettingsStore } from '../settingsStore';
import { Group, NumberField, Row } from '../controls';

export function SqlSection() {
  const s = useSettingsStore((st) => st.settings);
  const update = useSettingsStore((st) => st.update);
  const limits = SETTING_LIMITS;

  return (
    <>
      <Group title="Defaults for new connections">
        <Row
          label="Connection timeout"
          hint="Applies when you create a new connection. Existing connections keep their own timeouts."
        >
          <NumberField
            ariaLabel="Default connection timeout"
            value={s.connectTimeoutMs}
            scale={1000}
            min={limits.connectTimeoutMs.min}
            max={limits.connectTimeoutMs.max}
            width={72}
            suffix="seconds"
            onCommit={(connectTimeoutMs) => void update({ connectTimeoutMs })}
          />
        </Row>
        <Row label="Query timeout" hint="0 means no timeout. Also only for new connections.">
          <NumberField
            ariaLabel="Default query timeout"
            value={s.queryTimeoutMs}
            scale={1000}
            min={limits.queryTimeoutMs.min}
            max={limits.queryTimeoutMs.max}
            width={72}
            suffix="seconds"
            onCommit={(queryTimeoutMs) => void update({ queryTimeoutMs })}
          />
        </Row>
      </Group>
      <Group title="Rows">
        <Row label="Select Top rows" hint="Row count used by Select Top N in the explorer.">
          <NumberField
            ariaLabel="Default Select Top row count"
            value={s.selectTopCount}
            min={limits.selectTopCount.min}
            max={limits.selectTopCount.max}
            onCommit={(selectTopCount) => void update({ selectTopCount })}
          />
        </Row>
        <Row
          label="Maximum preview rows"
          hint="Rows kept in the grid for each result set (100 to 1,000,000). Larger values use more memory; export to get every row."
        >
          <NumberField
            ariaLabel="Maximum preview rows"
            value={s.previewRowLimit}
            min={limits.previewRowLimit.min}
            max={limits.previewRowLimit.max}
            onCommit={(previewRowLimit) => void update({ previewRowLimit })}
          />
        </Row>
      </Group>
      <Group title="Formatting">
        <Row label="Keyword case">
          <SegmentedControl<Settings['formatting']['keywordCase']>
            ariaLabel="Keyword case"
            value={s.formatting.keywordCase}
            onChange={(keywordCase) => void update({ formatting: { keywordCase } })}
            options={[
              { value: 'upper', label: 'UPPER' },
              { value: 'lower', label: 'lower' },
              { value: 'preserve', label: 'Preserve' },
            ]}
          />
        </Row>
        <Row label="Indent">
          <SegmentedControl
            ariaLabel="Indent width"
            value={String(s.formatting.indent)}
            onChange={(v) => void update({ formatting: { indent: v === '2' ? 2 : 4 } })}
            options={[
              { value: '2', label: '2 spaces' },
              { value: '4', label: '4 spaces' },
            ]}
          />
        </Row>
        <Row label="Indent with tabs" hint="Uses a tab character per indent level.">
          <Switch
            aria-label="Indent with tabs"
            checked={s.formatting.tabs}
            onCheckedChange={(tabs) => void update({ formatting: { tabs } })}
          />
        </Row>
      </Group>
      <Group title="Safety">
        <Row
          label="Ask before running on production connections"
          hint="Shows a confirmation before any query runs on a connection marked Production."
        >
          <Switch
            aria-label="Ask before running on production connections"
            checked={s.confirmProductionExecution}
            onCheckedChange={(confirmProductionExecution) => void update({ confirmProductionExecution })}
          />
        </Row>
      </Group>
    </>
  );
}
