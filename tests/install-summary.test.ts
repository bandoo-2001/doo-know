import { expect, it } from 'vitest';
import { installSummary } from '../scripts/install-summary.js';

it('explains loopback-only listening without advertising unconfigured addresses', () => {
  const output = installSummary({ origin: 'http://127.0.0.1:5173' });
  expect(output).toContain('http://127.0.0.1:5173');
  expect(output).toContain('仅允许本机');
  expect(output).not.toContain('192.168.1.233');
});
it('lists detected access URLs with reachability guidance', () => {
  const output = installSummary({
    host: '0.0.0.0',
    port: 6000,
    origin: 'http://192.168.1.233:6000',
  }, false, {
    tailscale0: [{
      address: '100.93.35.65', family: 'IPv4', internal: false,
      netmask: '255.255.255.255', mac: '00:00:00:00:00:00', cidr: '100.93.35.65/32',
    }],
  });
  expect(output).toContain('http://192.168.1.233:6000');
  expect(output).toContain('http://100.93.35.65:6000');
  expect(output).toContain('访问地址');
  expect(output).toContain('防火墙');
  expect(output.match(/http:\/\/192\.168\.1\.233:6000/g)).toHaveLength(1);
});
it('formats IPv6 listener and distinguishes foreground mode', () => {
  const output = installSummary({
    host: '::',
    port: 6000,
    origin: 'http://[2001:db8::1]:6000',
    serviceManaged: false,
  });
  expect(output).toContain('http://[2001:db8::1]:6000');
  expect(output).toContain('[::]:6000');
  expect(output).toContain('系统双栈');
  expect(output).toContain('dooknow serve');
  expect(output).not.toContain('start / stop');
});
