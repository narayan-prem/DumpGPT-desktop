import { describe, expect, it } from 'vitest';
import { collectManagedProviderProcessIds } from '../browser-coordinator';

describe('browser coordinator startup cleanup', () => {
  it('matches only managed provider Chrome processes', () => {
    const userDataPath = '/tmp/dumpgpt-user-data';
    const processIds = collectManagedProviderProcessIds(userDataPath, [
      {
        pid: 101,
        command: `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome --remote-debugging-port=9332 --user-data-dir=${userDataPath}/claude-chrome-profile --app=https://claude.ai`,
      },
      {
        pid: 102,
        command: `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome --remote-debugging-port=9331 --user-data-dir=${userDataPath}/chatgpt-chrome-profile --app=https://chatgpt.com`,
      },
      {
        pid: 103,
        command: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome --remote-debugging-port=9555 --user-data-dir=/tmp/other-profile',
      },
      {
        pid: 104,
        command: `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome --user-data-dir=${userDataPath}/gemini-chrome-profile --app=https://gemini.google.com/app`,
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
    const processIds = collectManagedProviderProcessIds(userDataPath, [
      {
        pid: 201,
        command: `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome --remote-debugging-port=9334 --user-data-dir=${userDataPath}/gemini-chrome-profile --app=https://gemini.google.com/app`,
      },
    ]);

    expect(processIds).toEqual([201]);
  });
});
