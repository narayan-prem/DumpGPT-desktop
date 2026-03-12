import type { LinearConversation, TopicGroup } from '../types';

/**
 * Groups conversations by topic using keyword matching.
 * Falls back to calendar quarter grouping when topics are unclear.
 */
export class TopicClassifier {
  private static readonly TOPIC_KEYWORDS: Record<string, string[]> = {
    'Programming': ['code', 'function', 'debug', 'api', 'typescript', 'python', 'javascript', 'react', 'node', 'rust', 'golang', 'sql', 'database', 'git', 'docker', 'deploy', 'bug', 'error', 'compile', 'runtime', 'algorithm', 'class', 'interface', 'refactor'],
    'Writing & Content': ['write', 'essay', 'blog', 'article', 'story', 'poem', 'draft', 'edit', 'grammar', 'tone', 'creative', 'fiction', 'nonfiction', 'outline', 'paragraph', 'proofread'],
    'Data & Analysis': ['data', 'analysis', 'chart', 'csv', 'statistics', 'regression', 'visualization', 'pandas', 'dataset', 'metrics', 'dashboard', 'excel', 'spreadsheet'],
    'Math & Science': ['math', 'equation', 'calculus', 'physics', 'chemistry', 'biology', 'theorem', 'proof', 'formula', 'integral', 'derivative'],
    'Business & Strategy': ['business', 'strategy', 'marketing', 'startup', 'revenue', 'customer', 'product', 'market', 'pricing', 'growth', 'pitch', 'investor'],
    'Learning & Education': ['learn', 'explain', 'teach', 'tutorial', 'course', 'study', 'concept', 'understand', 'example', 'homework', 'lecture'],
    'Design & UI': ['design', 'ui', 'ux', 'layout', 'color', 'font', 'css', 'tailwind', 'figma', 'wireframe', 'responsive', 'component'],
    'DevOps & Infrastructure': ['aws', 'cloud', 'kubernetes', 'terraform', 'ci/cd', 'pipeline', 'server', 'nginx', 'linux', 'devops', 'monitoring', 'logs'],
  };

  classify(conversations: LinearConversation[]): TopicGroup[] {
    const topicMap = new Map<string, string[]>();

    for (const conv of conversations) {
      const topic = this.detectTopic(conv);
      if (!topicMap.has(topic)) {
        topicMap.set(topic, []);
      }
      topicMap.get(topic)!.push(conv.id);
    }

    return Array.from(topicMap.entries())
      .map(([label, ids]) => ({
        label,
        conversationIds: ids,
        conversationCount: ids.length,
      }))
      .sort((a, b) => b.conversationCount - a.conversationCount);
  }

  private detectTopic(conv: LinearConversation): string {
    // Build a text blob from conversation title + first few messages
    const textParts = [conv.title.toLowerCase()];
    for (const msg of conv.messages.slice(0, 6)) {
      textParts.push(msg.content.toLowerCase().slice(0, 500));
    }
    const text = textParts.join(' ');

    // Score each topic
    let bestTopic = '';
    let bestScore = 0;

    for (const [topic, keywords] of Object.entries(TopicClassifier.TOPIC_KEYWORDS)) {
      let score = 0;
      for (const kw of keywords) {
        if (text.includes(kw)) score++;
      }
      if (score > bestScore) {
        bestScore = score;
        bestTopic = topic;
      }
    }

    // If no strong match, fall back to quarter-based grouping
    if (bestScore < 2) {
      return this.quarterLabel(conv.createTime);
    }

    return bestTopic;
  }

  private quarterLabel(date: Date): string {
    const year = date.getFullYear();
    const quarter = Math.ceil((date.getMonth() + 1) / 3);
    return `Q${quarter} ${year}`;
  }
}
