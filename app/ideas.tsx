import { useFocusEffect, useRouter } from 'expo-router';
import { useRemoteRefresh } from '../lib/remoteChanges';
import { useSQLiteContext } from 'expo-sqlite';
import { useCallback, useMemo, useState } from 'react';
import { FlatList, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { useIsDesktop } from '../lib/useDesktop';
import { SwipeableRow } from '../components/SwipeableRow';
import { showAlert } from '../lib/alert';
import { formatDateTimeDMY } from '../lib/format';
import { hapticWarning } from '../lib/haptics';
import { deleteIdea, listIdeas, listProjects, setIdeaDone, setIdeaEffort, setIdeaPriority, setIdeaProject } from '../lib/queries';
import { useThemeColors, type ThemeColors } from '../lib/theme';
import type { Idea, IdeaEffort, Project } from '../lib/types';

const EFFORT_LABEL: Record<IdeaEffort, string> = { quick_win: '⚡ Quick win', long_view: '🔭 Long view' };
// 'done' shows only ideas already built; every other filter shows open ideas only.
type EffortFilter = 'all' | IdeaEffort | 'done';

/** Ranked ideas first (1, 2, 3…), then the rest, newest first. */
function byPriority(a: Idea, b: Idea) {
  if (a.priority != null && b.priority != null && a.priority !== b.priority) return a.priority - b.priority;
  if ((a.priority == null) !== (b.priority == null)) return a.priority == null ? 1 : -1;
  return b.created_at.localeCompare(a.created_at);
}

export default function IdeasScreen() {
  const db = useSQLiteContext();
  const router = useRouter();
  // Desktop: ideas as a 3-column card grid.
  const isDesktop = useIsDesktop();
  const columns = isDesktop ? 3 : 1;
  const c = useThemeColors();
  const styles = useMemo(() => createStyles(c), [c]);
  const [ideas, setIdeas] = useState<Idea[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [search, setSearch] = useState('');
  const [effortFilter, setEffortFilter] = useState<EffortFilter>('all');
  const [sortByPriority, setSortByPriority] = useState(true);

  const reload = useCallback(async () => {
    const [ideaRows, projectRows] = await Promise.all([
      listIdeas(db, search || undefined),
      listProjects(db),
    ]);
    setIdeas(ideaRows);
    setProjects(projectRows);
  }, [db, search]);

  useRemoteRefresh(reload);

  useFocusEffect(
    useCallback(() => {
      reload();
    }, [reload])
  );

  const projectById = new Map(projects.map((p) => [p.id, p]));
  const shownIdeas = ideas
    .filter((i) => (effortFilter === 'done' ? !!i.done_at : !i.done_at))
    .filter((i) => effortFilter === 'all' || effortFilter === 'done' || i.effort === effortFilter)
    .sort(
      effortFilter === 'done'
        ? (a, b) => (b.done_at ?? '').localeCompare(a.done_at ?? '')
        : sortByPriority
          ? byPriority
          : (a, b) => b.created_at.localeCompare(a.created_at)
    );
  const doneCount = ideas.filter((i) => i.done_at).length;

  async function handleToggleDone(idea: Idea) {
    await setIdeaDone(db, idea.id, !idea.done_at);
    reload();
  }

  function handleSetEffort(idea: Idea) {
    const pick = (effort: IdeaEffort | null) => async () => {
      await setIdeaEffort(db, idea.id, effort);
      reload();
    };
    showAlert('Effort', idea.title, [
      { text: EFFORT_LABEL.quick_win, onPress: pick('quick_win') },
      { text: EFFORT_LABEL.long_view, onPress: pick('long_view') },
      ...(idea.effort ? [{ text: 'Clear', onPress: pick(null) }] : []),
      { text: 'Cancel', style: 'cancel' as const },
    ]);
  }

  function handleSetPriority(idea: Idea) {
    const pick = (priority: number | null) => async () => {
      await setIdeaPriority(db, idea.id, priority);
      reload();
    };
    const ranks = Array.from({ length: 10 }, (_, i) => i + 1);
    showAlert('Priority (1 = do first)', idea.title, [
      ...ranks.map((n) => ({ text: String(n), onPress: pick(n) })),
      ...(idea.priority != null ? [{ text: 'Clear', onPress: pick(null) }] : []),
      { text: 'Cancel', style: 'cancel' as const },
    ]);
  }

  function handleDelete(idea: Idea) {
    showAlert('Delete this idea?', idea.title, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: async () => {
          hapticWarning();
          await deleteIdea(db, idea.id);
          reload();
        },
      },
    ]);
  }

  function handleSetProject(idea: Idea) {
    const buttons = projects
      .filter((p) => !p.is_closed)
      .map((p) => ({
        text: p.name,
        onPress: async () => {
          await setIdeaProject(db, idea.id, p.id);
          reload();
        },
      }));
    if (idea.project_id) {
      buttons.push({
        text: 'Remove project',
        onPress: async () => {
          await setIdeaProject(db, idea.id, null);
          reload();
        },
      });
    }
    showAlert('Link to project', idea.title, [...buttons, { text: 'Cancel', style: 'cancel' }]);
  }

  function handlePromote(idea: Idea) {
    router.push({
      pathname: '/new-task',
      params: {
        prefillTitle: encodeURIComponent(idea.title),
        prefillDescription: encodeURIComponent(idea.body),
        prefillProjectId: idea.project_id ?? '',
        ideaId: idea.id,
      },
    });
  }

  return (
    <FlatList
      key={columns}
      numColumns={columns}
      style={styles.container}
      contentContainerStyle={[styles.content, isDesktop && styles.contentDesktop]}
      data={shownIdeas}
      keyExtractor={(i) => i.id}
      ListHeaderComponent={
        <View style={isDesktop ? { marginHorizontal: 6 } : undefined}>
          <TextInput
            style={[styles.searchInput, isDesktop && { maxWidth: 420 }]}
            value={search}
            onChangeText={setSearch}
            placeholder="🔍 Search ideas"
            placeholderTextColor={c.textMuted}
            clearButtonMode="while-editing"
          />
          <View style={styles.filterRow}>
            {(['all', 'quick_win', 'long_view', 'done'] as EffortFilter[]).map((f) => (
              <Pressable
                key={f}
                style={[styles.filterChip, effortFilter === f && styles.filterChipOn]}
                onPress={() => setEffortFilter(f)}
              >
                <Text style={[styles.filterText, effortFilter === f && styles.filterTextOn]}>
                  {f === 'all' ? 'All' : f === 'done' ? `✓ Done${doneCount ? ` (${doneCount})` : ''}` : EFFORT_LABEL[f]}
                </Text>
              </Pressable>
            ))}
            <View style={{ flex: 1 }} />
            {effortFilter !== 'done' && (
              <Pressable hitSlop={8} onPress={() => setSortByPriority((v) => !v)}>
                <Text style={styles.sortText}>{sortByPriority ? 'By priority' : 'Newest first'} ⇅</Text>
              </Pressable>
            )}
          </View>
        </View>
      }
      ListEmptyComponent={
        <Text style={styles.emptyText}>
          {effortFilter === 'done'
            ? 'No ideas marked done yet.'
            : 'No ideas saved yet — record or type one from the mic button.'}
        </Text>
      }
      renderItem={({ item }) => {
        const project = item.project_id ? projectById.get(item.project_id) : null;
        return (
          <View style={isDesktop ? styles.gridCell : undefined}>
          <SwipeableRow onDelete={() => handleDelete(item)}>
            <View
              style={[
                styles.row,
                isDesktop && styles.rowDesktop,
                { borderLeftColor: project?.color ?? c.border },
                item.done_at ? styles.rowDone : null,
              ]}
            >
              <View style={styles.titleRow}>
                <Pressable onPress={() => handleSetPriority(item)} hitSlop={6}>
                  <Text style={item.priority != null ? styles.priorityBadge : styles.badgeEmpty}>
                    {item.priority != null ? `#${item.priority}` : '#–'}
                  </Text>
                </Pressable>
                <Text style={[styles.title, { flex: 1 }]}>{item.title}</Text>
              </View>
              <Pressable onPress={() => handleSetEffort(item)} hitSlop={6} style={{ alignSelf: 'flex-start' }}>
                <Text style={item.effort ? styles.effortTag : styles.badgeEmpty}>
                  {item.effort ? EFFORT_LABEL[item.effort] : '+ Effort'}
                </Text>
              </Pressable>
              <Text style={styles.body}>{item.body}</Text>

              <View style={styles.footerRow}>
                <Pressable style={styles.projectTag} onPress={() => handleSetProject(item)}>
                  <Text style={project ? styles.projectTagText : styles.projectTagTextMuted}>
                    {project ? project.name : '+ Link to project'}
                  </Text>
                </Pressable>
                <View style={styles.actions}>
                  <Pressable style={styles.doneButton} onPress={() => handleToggleDone(item)}>
                    <Text style={styles.doneButtonText}>{item.done_at ? 'Reopen' : '✓ Done'}</Text>
                  </Pressable>
                  {!item.done_at && (
                    <Pressable style={styles.promoteButton} onPress={() => handlePromote(item)}>
                      <Text style={styles.promoteButtonText}>Promote to Task</Text>
                    </Pressable>
                  )}
                </View>
              </View>
              <Text style={styles.date}>
                {formatDateTimeDMY(item.created_at)}
                {item.created_by === 'claude' ? ' · 🤖 Claude' : ''}
                {item.done_at ? ` · ✓ Done ${formatDateTimeDMY(item.done_at)}` : ''}
              </Text>
            </View>
          </SwipeableRow>
          </View>
        );
      }}
    />
  );
}

function createStyles(c: ThemeColors) {
  return StyleSheet.create({
    container: { flex: 1, backgroundColor: c.background },
    content: { padding: 16 },
    contentDesktop: { padding: 22, width: '100%', maxWidth: 1600, alignSelf: 'center' },
    gridCell: { width: '33.333%', padding: 6 },
    rowDesktop: { marginBottom: 0, minHeight: 150, justifyContent: 'space-between' },
    searchInput: {
      borderWidth: 1,
      borderColor: c.border,
      borderRadius: 8,
      paddingHorizontal: 12,
      paddingVertical: 8,
      fontSize: 14,
      color: c.text,
      marginBottom: 12,
    },
    emptyText: { textAlign: 'center', marginTop: 40, color: c.textMuted },
    row: {
      padding: 14,
      borderRadius: 10,
      borderLeftWidth: 4,
      backgroundColor: c.surface,
      marginBottom: 12,
    },
    title: { fontSize: 16, fontWeight: '600', color: c.text },
    titleRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
    priorityBadge: { fontSize: 13, fontWeight: '700', color: c.link, minWidth: 26, lineHeight: 22 },
    badgeEmpty: { fontSize: 12, color: c.textMuted, minWidth: 26, lineHeight: 22 },
    effortTag: { fontSize: 12, color: c.textSecondary, marginTop: 4, fontWeight: '600' },
    filterRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 12, flexWrap: 'wrap' },
    filterChip: { paddingHorizontal: 10, paddingVertical: 5, borderRadius: 14, borderWidth: 1, borderColor: c.border },
    filterChipOn: { backgroundColor: c.accent, borderColor: c.accent },
    filterText: { fontSize: 12, color: c.text },
    filterTextOn: { color: c.accentText, fontWeight: '600' },
    sortText: { fontSize: 12, color: c.link },
    body: { fontSize: 14, color: c.textSecondary, marginTop: 6, lineHeight: 20 },
    footerRow: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      marginTop: 10,
    },
    projectTag: { flexShrink: 1 },
    rowDone: { opacity: 0.7 },
    actions: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    doneButton: {
      borderWidth: 1,
      borderColor: c.border,
      borderRadius: 7,
      paddingHorizontal: 10,
      paddingVertical: 4,
    },
    doneButtonText: { fontSize: 11, fontWeight: '700', color: c.text },
    projectTagText: { fontSize: 11, color: c.textMuted },
    projectTagTextMuted: { fontSize: 12, color: c.link },
    promoteButton: {
      backgroundColor: c.accent,
      borderRadius: 7,
      paddingHorizontal: 10,
      paddingVertical: 5,
    },
    promoteButtonText: { fontSize: 11, fontWeight: '700', color: c.accentText },
    date: { fontSize: 11, color: c.textMuted, marginTop: 8 },
  });
}
