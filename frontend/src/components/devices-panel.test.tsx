import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { DevicesView } from '../lib/devices';
import { DevicesPanel, type DevicesPanelProps, pairingUri } from './DevicesPanel';

const NOW = 1_700_000_000_000;

function render(element: ReactElement): string {
  return renderToStaticMarkup(element);
}

function baseProps(overrides: Partial<DevicesPanelProps> = {}): DevicesPanelProps {
  return {
    view: { devices: [], pairing: null, linking: null },
    selfDeviceId: 'dev_self1',
    now: NOW,
    qrDataUrl: null,
    codeInput: '',
    copied: false,
    onCodeInputChange: () => {},
    onRefresh: () => {},
    onStartLink: () => {},
    onCancelPairing: () => {},
    onApprove: () => {},
    onDeny: () => {},
    onPair: () => {},
    onCopy: () => {},
    onRevoke: () => {},
    ...overrides,
  };
}

const SELF_ROW = {
  deviceId: 'dev_self1',
  name: 'Web browser',
  kind: 'self' as const,
  createdAt: 1,
  lastSeenAt: NOW - 60_000,
  expiresAt: null,
  revoked: false,
  pushEnabled: false,
  tokenSet: false,
  connected: true,
};

const LINKED_ROW = {
  deviceId: 'dev_linked9',
  name: 'Phone',
  kind: 'linked' as const,
  createdAt: 2,
  lastSeenAt: NOW - 300_000,
  expiresAt: NOW + 86_400_000,
  revoked: false,
  pushEnabled: false,
  tokenSet: true,
  connected: false,
};

test('pairingUri carries the documented scheme', () => {
  assert.equal(pairingUri('ABCD2345'), 'sk-keyhole:pair:ABCD2345');
});

test('device rows render badges, expiry and revoke controls — never a push toggle', () => {
  const html = render(
    <DevicesPanel
      {...baseProps({
        view: { devices: [SELF_ROW, LINKED_ROW], pairing: null, linking: null },
      })}
    />,
  );
  assert.ok(html.includes('This device'));
  assert.ok(html.includes('Linked device'));
  assert.ok(html.includes('Phone'));
  assert.ok(html.includes('dev_linked9'));
  assert.ok(html.includes('Revoke'));
  assert.ok(html.includes('Link a device'));
  // Web has no push bridge: the panel must not offer any push control.
  assert.equal(/push/i.test(html), false);
  assert.equal(html.includes('type="checkbox"'), false);
});

test('a revoked row loses its revoke button and shows the badge', () => {
  const html = render(
    <DevicesPanel
      {...baseProps({
        view: {
          devices: [{ ...LINKED_ROW, revoked: true }],
          pairing: null,
          linking: null,
        },
      })}
    />,
  );
  assert.ok(html.includes('Revoked'));
  assert.equal(html.includes('>Revoke<'), false);
});

test('an expired linked row shows the Expired badge', () => {
  const html = render(
    <DevicesPanel
      {...baseProps({
        view: {
          devices: [{ ...LINKED_ROW, expiresAt: NOW - 1000 }],
          pairing: null,
          linking: null,
        },
      })}
    />,
  );
  assert.ok(html.includes('Expired'));
});

test('open pairing session shows the QR, the code and waits for the request', () => {
  const html = render(
    <DevicesPanel
      {...baseProps({
        qrDataUrl: 'data:image/png;base64,AAA',
        view: {
          devices: [],
          pairing: { pairingId: 'p1', code: 'ABCD2345', expiresAt: NOW, deviceName: null },
          linking: null,
        },
      })}
    />,
  );
  assert.ok(html.includes('ABCD2345'));
  assert.ok(html.includes('data:image/png;base64,AAA'));
  assert.ok(html.includes('enter this code'));
  assert.equal(html.includes('Approve'), false);
  assert.ok(html.includes('Cancel'));
});

test('an incoming request renders the approve/deny prompt with the device name', () => {
  const html = render(
    <DevicesPanel
      {...baseProps({
        view: {
          devices: [],
          pairing: { pairingId: 'p1', code: 'ABCD2345', expiresAt: NOW, deviceName: 'Laptop' },
          linking: null,
        },
      })}
    />,
  );
  assert.ok(html.includes('Laptop'));
  assert.ok(html.includes('>Approve<'));
  assert.ok(html.includes('>Deny<'));
});

test('secondary flow surfaces each terminal state', () => {
  const states: DevicesView['linking'][] = [
    { phase: 'waiting', message: null },
    { phase: 'linked', message: null },
    { phase: 'denied', message: null },
    { phase: 'expired', message: null },
    { phase: 'error', message: 'Could not import the key material. Try pairing again.' },
  ];
  const expected = [
    'Waiting for approval',
    'Device linked — your conversations are now available here.',
    'Pairing was denied',
    'Pairing code expired',
    'Could not import the key material',
  ];
  for (const [index, linking] of states.entries()) {
    const html = render(
      <DevicesPanel
        {...baseProps({
          view: { devices: [], pairing: null, linking },
        })}
      />,
    );
    assert.ok(html.includes(expected[index] ?? ''), `state ${String(linking?.phase)}`);
  }
});

test('the pair button is disabled until a code is typed', () => {
  const empty = render(<DevicesPanel {...baseProps({ codeInput: '' })} />);
  assert.ok(empty.includes('disabled=""'), 'empty input disables the Pair button');
  const typed = render(<DevicesPanel {...baseProps({ codeInput: 'ABCD2345' })} />);
  const pairButton = /<button[^>]*>Pair<\/button>/.exec(typed)?.[0] ?? '';
  assert.ok(pairButton.length > 0, 'Pair button renders once a code is typed');
  assert.equal(pairButton.includes('disabled=""'), false);
});
