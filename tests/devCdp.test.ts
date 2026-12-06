import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  DEV_CDP_PORT_ENV,
  applyDevCdp,
  resolveDevCdpPort,
  stripDevCdpSwitches,
  type DevCdpTarget,
} from '../src/main/appIdentity';
import { tempDir } from './helpers';

const DEV_ENV = { ELECTRON_RENDERER_URL: 'http://localhost:5173' };

function fakeTarget(isPackaged: boolean, existingSwitches: readonly string[] = [], userData = tempDir()): {
  target: DevCdpTarget;
  appended: [string, string | undefined][];
  userData: string;
} {
  const switches = new Set(existingSwitches);
  const appended: [string, string | undefined][] = [];
  return {
    userData,
    target: {
      isPackaged,
      getPath: () => userData,
      commandLine: {
        hasSwitch: (name) => switches.has(name),
        appendSwitch: (name, value) => {
          switches.add(name);
          appended.push([name, value]);
        },
      },
    },
    appended,
  };
}

describe('resolveDevCdpPort', () => {
  it('defaults to ephemeral port 0 when unset, blank, or 0', () => {
    for (const raw of [undefined, '', '   ', '0', ' 0 ']) {
      expect(resolveDevCdpPort(raw)).toBe(0);
    }
  });

  it('accepts valid integer ports in 1..65535', () => {
    expect(resolveDevCdpPort('1')).toBe(1);
    expect(resolveDevCdpPort('9337')).toBe(9337);
    expect(resolveDevCdpPort(' 9222 ')).toBe(9222);
    expect(resolveDevCdpPort('65535')).toBe(65535);
  });

  it('disables CDP on opt-out keywords and invalid values', () => {
    for (const raw of ['off', 'OFF', 'false', 'False', 'disabled', 'none', ' NONE ', '65536', '-1', '00', '09222', '9337.5', '9337abc', '1e3', 'invalid']) {
      expect(resolveDevCdpPort(raw)).toBeNull();
    }
  });
});

describe('applyDevCdp', () => {
  it('appends loopback address and ephemeral port 0 in unpackaged dev launches by default', () => {
    const { target, appended } = fakeTarget(false);
    expect(applyDevCdp(target, ['electron', '.'], DEV_ENV)).toBe(0);
    expect(appended).toEqual([
      ['remote-debugging-address', '127.0.0.1'],
      ['remote-debugging-port', '0'],
    ]);
  });

  it('never enables CDP or touches profile files in packaged builds, even when env vars are set', () => {
    const { target, appended, userData } = fakeTarget(true);
    const activePortFile = join(userData, 'DevToolsActivePort');
    writeFileSync(activePortFile, '9222\n/devtools/browser/test\n');
    expect(applyDevCdp(target, ['chattypop'], { ...DEV_ENV, [DEV_CDP_PORT_ENV]: '9222' })).toBeNull();
    expect(appended).toEqual([]);
    expect(existsSync(activePortFile)).toBe(true);
  });

  it('does not auto-enable CDP on unpackaged non-dev launches (e.g. pnpm preview) and clears stale records', () => {
    const { target, appended, userData } = fakeTarget(false);
    const activePortFile = join(userData, 'DevToolsActivePort');
    writeFileSync(activePortFile, '56260\n/devtools/browser/stale\n');
    expect(applyDevCdp(target, ['electron', '.'], {})).toBeNull();
    expect(appended).toEqual([]);
    expect(existsSync(activePortFile)).toBe(false);
  });

  it('backs off when remote-debugging-port is already on the command line or in argv', () => {
    const bySwitch = fakeTarget(false, ['remote-debugging-port']);
    expect(applyDevCdp(bySwitch.target, ['electron', '.'], DEV_ENV)).toBeNull();
    expect(bySwitch.appended).toEqual([]);

    for (const argv of [
      ['electron', '.', '--remote-debugging-port=9222'],
      ['electron', '.', '--remote-debugging-port', '9222'],
      ['electron', '.', '--remote-debugging-port=0'],
    ]) {
      const byArgv = fakeTarget(false);
      expect(applyDevCdp(byArgv.target, argv, DEV_ENV)).toBeNull();
      expect(byArgv.appended).toEqual([]);
    }
  });

  it('ignores --remote-debugging-port tokens after -- separator', () => {
    const { target, appended } = fakeTarget(false);
    expect(applyDevCdp(target, ['electron', '.', '--', '--remote-debugging-port=9222'], DEV_ENV)).toBe(0);
    expect(appended).toEqual([
      ['remote-debugging-address', '127.0.0.1'],
      ['remote-debugging-port', '0'],
    ]);
  });

  it('honors fixed port overrides and clears stale DevToolsActivePort on opt-out or invalid CHATTYPOP_CDP_PORT', () => {
    const fixed = fakeTarget(false);
    expect(applyDevCdp(fixed.target, ['electron', '.'], { ...DEV_ENV, [DEV_CDP_PORT_ENV]: '9444' })).toBe(9444);
    expect(fixed.appended).toEqual([
      ['remote-debugging-address', '127.0.0.1'],
      ['remote-debugging-port', '9444'],
    ]);

    for (const value of ['off', 'false', 'disabled', 'none', '70000', 'bad']) {
      const disabled = fakeTarget(false);
      const stale = join(disabled.userData, 'DevToolsActivePort');
      writeFileSync(stale, '56260\n/devtools/browser/stale\n');
      expect(applyDevCdp(disabled.target, ['electron', '.'], { ...DEV_ENV, [DEV_CDP_PORT_ENV]: value })).toBeNull();
      expect(disabled.appended).toEqual([]);
      expect(existsSync(stale)).toBe(false);
    }
  });
});

describe('stripDevCdpSwitches', () => {
  it('removes both remote-debugging switches so a quitting secondary instance cannot clobber DevToolsActivePort', () => {
    const removed: string[] = [];
    stripDevCdpSwitches({ removeSwitch: (name) => removed.push(name) });
    expect(removed).toEqual(['remote-debugging-port', 'remote-debugging-address']);
  });
});
