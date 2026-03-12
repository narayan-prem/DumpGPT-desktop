import { describe, expect, it } from 'vitest';
import { buildGemInstructions } from '../gemini-instructions';

describe('buildGemInstructions', () => {
  it('combines project description, custom instructions, and memory text', () => {
    const result = buildGemInstructions(
      {
        description: 'Imported ChatGPT archive for debugging conversations.',
        customInstructions: 'Prioritize concise fixes and root-cause analysis.',
      },
      '## About Me\n- I prefer TypeScript examples.',
    );

    expect(result).toContain('Imported ChatGPT archive for debugging conversations.');
    expect(result).toContain('Project-specific instructions');
    expect(result).toContain('Prioritize concise fixes and root-cause analysis.');
    expect(result).toContain('User preferences to honor in responses');
    expect(result).toContain('I prefer TypeScript examples.');
  });

  it('omits empty optional sections', () => {
    const result = buildGemInstructions({
      description: 'Archive for product planning.',
    });

    expect(result).toBe('Archive for product planning.');
  });
});
