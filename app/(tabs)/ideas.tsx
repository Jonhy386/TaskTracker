import { useFocusEffect, useRouter } from 'expo-router';
import { useRemoteRefresh } from '../../lib/remoteChanges';
import { useSQLiteContext } from 'expo-sqlite';
import { useCallback, useMemo, useState } from 'react';
import { FlatList, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { useIsDesktop } from '../../lib/useDesktop';
import { SwipeableRow } from '../../components/SwipeableRow';
import { showAlert } from '../../lib/alert';
import { formatDateTimeDMY } from '../../lib/format';
import { hapticWarning } from '../../lib/haptics';
import { deleteIdea, listIdeas, listProjects, setIdeaProject } from '../../lib/queries';
import { useThemeColors, type ThemeColors } from '../../lib/theme';
import type { Idea, Project } from '../../lib/types';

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
      data={ideas}
      keyExtractor={(i) => i.id}
      ListHeaderComponent={
        <TextInput
          style={[styles.searchInput, isDesktop && { marginHorizontal: 6, maxWidth: 420 }]}
          value={search}
          onChangeText={setSearch}
          placeholder="🔍 Search ideas"
          placeholderTextColor={c.textMuted}
          clearButtonMode="while-editing"
        />
      }
      ListEmptyComponent={
        <Text style={styles.emptyText}>
          No ideas saved yet — record or type one from the mic button.
        </Text>
      }
      renderItem={({ item }) => {
        const project = item.project_id ? projectById.get(item.project_id) : null;
        return (
          <View style={isDesktop ? styles.gridCell : undefined}>
          <SwipeableRow onDelete={() => handleDelete(item)}>
            <View style={[styles.row, isDesktop && styles.rowDesktop, { borderLeftColor: project?.color ?? c.border }]}>
              <Text style={styles.title}>{item.title}</Text>
              <Text style={styles.body}>{item.body}</Text>

              <View style={styles.footerRow}>
                <Pressable style={styles.projectTag} onPress={() => handleSetProject(item)}>
                  <Text style={project ? styles.projectTagText : styles.projectTagTextMuted}>
                    {project ? project.name : '+ Link to project'}
                  </Text>
                </Pressable>
                <Pressable style={styles.promoteButton} onPress={() => handlePromote(item)}>
                  <Text style={styles.promoteButtonText}>Promote to Task</Text>
                </Pressable>
              </View>
              <Text style={styles.date}>
                {formatDateTimeDMY(item.created_at)}
                {item.created_by === 'claude' ? ' · 🤖 Claude' : ''}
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
    body: { fontSize: 14, color: c.textSecondary, marginTop: 6, lineHeight: 20 },
    footerRow: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      marginTop: 10,
    },
    projectTag: { flexShrink: 1 },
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
