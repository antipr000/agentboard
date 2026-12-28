import { createElement } from 'react';
import type { IconNode } from '../shared/components';

/** Renders a lucide icon node (the same data the server uses for SVG export). */
export function NodeIcon({ node, size = 24, color = 'currentColor', strokeWidth = 2 }: { node: IconNode; size?: number; color?: string; strokeWidth?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round">
      {node.map(([tag, attrs], i) => {
        const { key: _k, ...rest } = attrs as Record<string, string>;
        return createElement(tag, { key: i, ...rest });
      })}
    </svg>
  );
}
