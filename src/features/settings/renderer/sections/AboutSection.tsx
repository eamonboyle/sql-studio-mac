import { useEffect, useState } from 'react';
import { appInfo, type AppInfo } from '@app/contracts';
import { ipc } from '@shared/ipc/renderer/client';
import { Group, Row } from '../controls';

export function AboutSection() {
  const [info, setInfo] = useState<AppInfo | null>(null);
  useEffect(() => {
    void ipc.invoke(appInfo).then(setInfo, () => setInfo(null));
  }, []);
  const value = (text: string | undefined) => <span className="text-sm text-primary tabular-nums">{text ?? '…'}</span>;

  return (
    <>
      <Group>
        <Row label="Version">{value(info ? `${info.name} ${info.version}` : undefined)}</Row>
        <Row label="Electron">{value(info?.electron)}</Row>
        <Row label="Chromium">{value(info?.chrome)}</Row>
        <Row label="Node.js">{value(info?.node)}</Row>
      </Group>
      <p className="pt-2 text-sm text-secondary" data-testid="about-privacy">
        No telemetry. Nothing leaves this Mac except your connections to SQL Server.
      </p>
    </>
  );
}
