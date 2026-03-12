import JSZip from 'jszip';
import type {
  OpenAIConversation,
  OpenAIExportData,
  OpenAIUserProfile,
  ExportFileAsset,
} from '../types';
import { buildSourceProjectContainers } from './source-projects';

type ProgressCallback = (progress: number, step: string) => void;

const BATCH_SIZE = 50;

/**
 * Parses OpenAI ZIP exports in the browser.
 * Accepts ArrayBuffer from the File API and processes conversations
 * in chunks to avoid memory pressure on large exports.
 */
export class ZipParser {
  async parse(buffer: ArrayBuffer, onProgress?: ProgressCallback): Promise<OpenAIExportData> {
    onProgress?.(0.1, 'Reading ZIP file...');
    const zip = await JSZip.loadAsync(buffer);

    onProgress?.(0.2, 'Looking for conversations.json...');
    const conversations = await this.extractConversations(zip, onProgress);

    onProgress?.(0.7, 'Looking for user profile...');
    const user = await this.extractUserProfile(zip);

    onProgress?.(0.8, 'Scanning for file assets...');
    const fileAssets = await this.extractFileAssets(zip);

    let messageCount = 0;
    for (const conv of conversations) {
      messageCount += Object.values(conv.mapping).filter(
        node => node.message?.author?.role === 'user' || node.message?.author?.role === 'assistant'
      ).length;
    }

    onProgress?.(1.0, 'ZIP parsing complete');

    return {
      conversations,
      user,
      messageCount,
      fileAssets,
      sourceProjects: buildSourceProjectContainers(conversations),
    };
  }

  private async extractConversations(zip: JSZip, onProgress?: ProgressCallback): Promise<OpenAIConversation[]> {
    // conversations.json can be at root or inside a subdirectory
    const candidates = [
      'conversations.json',
      ...Object.keys(zip.files).filter(f => f.endsWith('/conversations.json') || f.endsWith('conversations.json')),
    ];

    for (const path of candidates) {
      const file = zip.file(path);
      if (file) {
        const text = await file.async('text');
        try {
          const parsed = JSON.parse(text);
          if (Array.isArray(parsed)) {
            onProgress?.(0.5, `Found ${parsed.length} conversations`);
            return parsed as OpenAIConversation[];
          }
        } catch {
          // Try next candidate
        }
      }
    }

    throw new Error('Could not find conversations.json in the ZIP export. Make sure this is a ChatGPT data export.');
  }

  private async extractUserProfile(zip: JSZip): Promise<OpenAIUserProfile | undefined> {
    const candidates = [
      'user.json',
      ...Object.keys(zip.files).filter(f => f.endsWith('user.json')),
    ];

    for (const path of candidates) {
      const file = zip.file(path);
      if (file) {
        try {
          const text = await file.async('text');
          return JSON.parse(text) as OpenAIUserProfile;
        } catch {
          // continue
        }
      }
    }
    return undefined;
  }

  private async extractFileAssets(zip: JSZip): Promise<ExportFileAsset[]> {
    const assets: ExportFileAsset[] = [];

    for (const [path, file] of Object.entries(zip.files)) {
      if (file.dir) continue;
      // Skip the main JSON files
      if (path.endsWith('conversations.json') || path.endsWith('user.json') || path.endsWith('model_comparisons.json') || path.endsWith('message_feedback.json')) {
        continue;
      }

      const data = await file.async('uint8array');
      assets.push({
        path,
        originalName: path.split('/').pop() || path,
        size: data.byteLength,
      });
    }

    return assets;
  }
}
