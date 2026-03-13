import { describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { collectManagedProviderProcessIds } from '../browser-coordinator';
import { parseWindowsNetstatPids, parseWindowsProcessList } from '../browser-coordinator';

describe('browser coordinator startup cleanup', () => {
  it('matches only managed provider Chrome processes', () => {
    const userDataPath = '/tmp/dumpgpt-user-data';
    const claudeProfileDir = join(userDataPath, 'claude-chrome-profile');
    const chatgptProfileDir = join(userDataPath, 'chatgpt-chrome-profile');
    const processIds = collectManagedProviderProcessIds(userDataPath, [
      {
        pid: 101,
        command: `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome --remote-debugging-port=9332 --user-data-dir=${claudeProfileDir} --app=https://claude.ai`,
      },
      {
        pid: 102,
        command: `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome --remote-debugging-port=9331 --user-data-dir=${chatgptProfileDir} --app=https://chatgpt.com`,
      },
      {
        pid: 103,
        command: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome --remote-debugging-port=9555 --user-data-dir=/tmp/other-profile',
      },
      {
        pid: 104,
        command: `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome --user-data-dir=${claudeProfileDir} --app=https://claude.ai`,
      },
      {
        pid: 105,
        command: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome --remote-debugging-port=9332 --user-data-dir=/tmp/not-ours',
      },
    ]);

    expect(processIds.sort((left, right) => left - right)).toEqual([101, 102, 104]);
  });

  it('deduplicates processes matched by both port and profile directory', () => {
    const userDataPath = '/tmp/dumpgpt-user-data';
    const claudeProfileDir = join(userDataPath, 'claude-chrome-profile');
    const processIds = collectManagedProviderProcessIds(userDataPath, [
      {
        pid: 201,
        command: `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome --remote-debugging-port=9332 --user-data-dir=${claudeProfileDir} --app=https://claude.ai`,
      },
    ]);

    expect(processIds).toEqual([201]);
  });

  it('parses windows netstat output for remote-debugging listeners', () => {
    const output = [
      'Active Connections',
      '',
      '  Proto  Local Address          Foreign Address        State           PID',
      '  TCP    127.0.0.1:9332         0.0.0.0:0              LISTENING       41200',
      '  TCP    127.0.0.1:5199         0.0.0.0:0              LISTENING       41201',
      '  TCP    [::1]:9332             [::]:0                 LISTENING       41202',
    ].join('\r\n');

    expect(parseWindowsNetstatPids(output, 9332).sort((left, right) => left - right)).toEqual([41200, 41202]);
  });

  it('parses windows process listings from powershell json', () => {
    const output = JSON.stringify([
      { ProcessId: 3001, CommandLine: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe --remote-debugging-port=9332' },
      { ProcessId: 3002, CommandLine: null },
      { ProcessId: 3003, CommandLine: 'C:\\Program Files\\nodejs\\node.exe server.js' },
    ]);

    expect(parseWindowsProcessList(output)).toEqual([
      {
        pid: 3001,
        command: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe --remote-debugging-port=9332',
      },
      {
        pid: 3003,
        command: 'C:\\Program Files\\nodejs\\node.exe server.js',
      },
    ]);
  });
});
