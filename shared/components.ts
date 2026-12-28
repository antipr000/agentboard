// Architecture components (Lucidchart-style building blocks) and colour palettes.
import {
  Activity, AppWindow, Bell, Bot, Boxes, Clock, Cloud, Container, CreditCard, Cpu, Database,
  DatabaseZap, FileText, Globe, HardDrive, KeyRound, ListEnd, Mail, MessageSquare, Network, Plug,
  Search, Server, ShieldCheck, Smartphone, Sparkles, Split, User, Users, Webhook, Workflow, Zap,
} from 'lucide';

/** A lucide icon: a list of [svg tag, attributes] drawn on a 24×24 grid. */
export type IconNode = [string, Record<string, string | number>][];

export interface ComponentKind {
  kind: string;
  name: string;
  group: 'People & clients' | 'Compute' | 'Data' | 'Integration' | 'Infrastructure';
  icon: IconNode;
  color: string;
}

const k = (kind: string, name: string, group: ComponentKind['group'], icon: unknown, color: string): ComponentKind =>
  ({ kind, name, group, icon: icon as IconNode, color });

export const COMPONENTS: ComponentKind[] = [
  k('user', 'User', 'People & clients', User, '#6366f1'),
  k('users', 'Users', 'People & clients', Users, '#6366f1'),
  k('browser', 'Web app', 'People & clients', AppWindow, '#0ea5e9'),
  k('mobile', 'Mobile app', 'People & clients', Smartphone, '#0ea5e9'),
  k('service', 'Service', 'Compute', Server, '#2563eb'),
  k('api', 'API gateway', 'Compute', Network, '#2563eb'),
  k('function', 'Function', 'Compute', Zap, '#f59e0b'),
  k('worker', 'Worker', 'Compute', Cpu, '#2563eb'),
  k('container', 'Container', 'Compute', Container, '#2563eb'),
  k('llm', 'LLM', 'Compute', Sparkles, '#a855f7'),
  k('agent', 'AI agent', 'Compute', Bot, '#a855f7'),
  k('scheduler', 'Scheduler', 'Compute', Clock, '#64748b'),
  k('database', 'Database', 'Data', Database, '#16a34a'),
  k('cache', 'Cache', 'Data', DatabaseZap, '#dc2626'),
  k('queue', 'Queue', 'Data', ListEnd, '#ea580c'),
  k('storage', 'Storage', 'Data', HardDrive, '#16a34a'),
  k('search', 'Search index', 'Data', Search, '#16a34a'),
  k('file', 'File', 'Data', FileText, '#64748b'),
  k('external', 'External API', 'Integration', Plug, '#64748b'),
  k('webhook', 'Webhook', 'Integration', Webhook, '#64748b'),
  k('email', 'Email', 'Integration', Mail, '#0891b2'),
  k('notification', 'Notifications', 'Integration', Bell, '#0891b2'),
  k('chat', 'Chat', 'Integration', MessageSquare, '#0891b2'),
  k('payments', 'Payments', 'Integration', CreditCard, '#0d9488'),
  k('workflow', 'Workflow', 'Integration', Workflow, '#7c3aed'),
  k('cloud', 'Cloud', 'Infrastructure', Cloud, '#0284c7'),
  k('cdn', 'CDN', 'Infrastructure', Globe, '#0284c7'),
  k('loadbalancer', 'Load balancer', 'Infrastructure', Split, '#0284c7'),
  k('auth', 'Auth', 'Infrastructure', ShieldCheck, '#be123c'),
  k('secrets', 'Secrets', 'Infrastructure', KeyRound, '#be123c'),
  k('monitoring', 'Monitoring', 'Infrastructure', Activity, '#475569'),
  k('cluster', 'Cluster', 'Infrastructure', Boxes, '#475569'),
];

export const COMPONENT_BY_KIND: Record<string, ComponentKind> = Object.fromEntries(COMPONENTS.map((c) => [c.kind, c]));

export function componentKind(kind: string): ComponentKind {
  return COMPONENT_BY_KIND[kind] ?? COMPONENT_BY_KIND.service;
}

export const STROKE_COLORS = ['#1f2937', '#64748b', '#dc2626', '#ea580c', '#ca8a04', '#16a34a', '#2563eb', '#7c3aed', '#db2777'];

export const FILL_COLORS = ['none', '#ffffff', '#f1f5f9', '#fee2e2', '#ffedd5', '#fef9c3', '#dcfce7', '#dbeafe', '#ede9fe', '#fce7f3'];

export const STICKY_COLORS = ['#fef08a', '#fed7aa', '#fecdd3', '#bbf7d0', '#bfdbfe', '#e9d5ff'];
