import type {
  ChatGPTConnectionStatus,
  ClaudeConnectionStatus,
} from '../shared/types';

export interface ChatGPTConnectionProbe {
  ok?: boolean;
  id?: string;
  email?: string;
  name?: string;
  total?: number;
  error?: string;
}

export function assessChatGPTConnection(probe: ChatGPTConnectionProbe): ChatGPTConnectionStatus {
  if (!probe.ok || (!probe.email && !probe.id && !probe.name)) {
    return {
      connected: false,
      error: probe.error ?? 'Please sign in to ChatGPT in the popup window',
    };
  }

  return {
    connected: true,
    userEmail: probe.email || probe.name || 'Connected',
    conversationCount: probe.total ?? 0,
  };
}

export interface ClaudeConnectionProbe {
  url?: string;
  text?: string;
  hasAppContent?: boolean;
  error?: string;
}

export function assessClaudeConnection(probe: ClaudeConnectionProbe): ClaudeConnectionStatus {
  const url = probe.url ?? '';
  const text = (probe.text ?? '').toLowerCase();
  const hasAppContent = !!probe.hasAppContent;
  const normalizedUrl = url.toLowerCase();
  const onGoogleAuth = normalizedUrl.includes('accounts.google.com');
  const onClaudeLogin = normalizedUrl.includes('claude.ai/login');
  const onClaudeAuth = normalizedUrl.includes('claude.ai/auth');
  const authTextDetected = [
    'sign in to claude',
    'log in to claude',
    'continue with google',
    'continue with email',
    'welcome back',
  ].some(candidate => text.includes(candidate));

  if (probe.error) {
    return {
      connected: false,
      error: probe.error,
    };
  }

  if (onGoogleAuth || onClaudeLogin || onClaudeAuth || authTextDetected) {
    return {
      connected: false,
      error: 'Please sign in to Claude in the popup window',
    };
  }

  if (!hasAppContent) {
    return {
      connected: false,
      error: 'Open Claude in the popup window and finish loading the app',
    };
  }

  return {
    connected: true,
    note: 'Claude popup ready',
  };
}

export interface DeepDomNode {
  nodeId?: number;
  nodeName?: string;
  attributes?: string[];
  children?: DeepDomNode[];
  shadowRoots?: DeepDomNode[];
  contentDocument?: DeepDomNode;
}

export function findDeepFileInputNodeId(node: DeepDomNode | undefined): number | null {
  if (!node) {
    return null;
  }

  const attrs = toAttributeMap(node.attributes ?? []);
  if (node.nodeName === 'INPUT' && attrs.type?.toLowerCase() === 'file' && node.nodeId) {
    return node.nodeId;
  }

  for (const child of [
    ...(node.children ?? []),
    ...(node.shadowRoots ?? []),
    ...(node.contentDocument ? [node.contentDocument] : []),
  ]) {
    const match = findDeepFileInputNodeId(child);
    if (match) {
      return match;
    }
  }

  return null;
}

function toAttributeMap(attributes: string[]): Record<string, string> {
  const map: Record<string, string> = {};
  for (let index = 0; index < attributes.length; index += 2) {
    const key = attributes[index];
    const value = attributes[index + 1];
    if (key) {
      map[key] = value ?? '';
    }
  }
  return map;
}
