// One definition of the More menu, shared by the phone (More tab) and the
// desktop sidebar so the two never drift apart.
export type MoreRoute =
  | '/tasks'
  | '/ideas'
  | '/friday-review'
  | '/project-plans'
  | '/project-board'
  | '/outlook-import'
  | '/calendar'
  | '/clients'
  | '/gantt'
  | '/versions'
  | '/estimates'
  | '/needs-review'
  | '/classify'
  | '/settings';

export type MoreItem = { label: string; icon: string; route: MoreRoute };

export const MORE_GROUPS: { title: string; items: MoreItem[] }[] = [
  {
    title: 'Work',
    items: [
      { label: 'Tasks', icon: '✅', route: '/tasks' },
      { label: 'Ideas', icon: '💡', route: '/ideas' },
    ],
  },
  {
    title: 'Planning',
    items: [
      { label: 'Friday review', icon: '🗒️', route: '/friday-review' },
      { label: 'Project plans', icon: '🧭', route: '/project-plans' },
      { label: 'Versions', icon: '🏷️', route: '/versions' },
      // Hidden for now; restore this line to bring the board back.
      // { label: 'Project board (new)', icon: '🗂️', route: '/project-board' },
      { label: 'Import from Outlook', icon: '📥', route: '/outlook-import' },
    ],
  },
  {
    title: 'Reports',
    items: [
      { label: 'Calendar', icon: '📅', route: '/calendar' },
      { label: 'Client view', icon: '🤝', route: '/clients' },
      { label: 'Gantt projects', icon: '📐', route: '/gantt' },
      { label: 'Estimates vs actual', icon: '🎯', route: '/estimates' },
    ],
  },
];

// Only shown when they have something pending; placed just above Settings.
export const ALERT_ITEMS: { item: MoreItem; key: 'pending' | 'unclassified' }[] = [
  { item: { label: 'Needs review', icon: '📋', route: '/needs-review' }, key: 'pending' },
  { item: { label: 'Unclassified tasks', icon: '🏷️', route: '/classify' }, key: 'unclassified' },
];

export const SETTINGS_ITEM: MoreItem = { label: 'Settings', icon: '⚙️', route: '/settings' };
