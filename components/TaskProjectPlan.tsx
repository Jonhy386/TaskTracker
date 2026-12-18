// On a task of a managed project ("I'm managing a project here"): which
// macro-plan phase it moves forward, and whether it's the project's next action.
import { useRouter } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useEffect, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { isMeeting } from '../lib/meetings';
import { isManaged, loadPhases, type ProjectPhase } from '../lib/projectPlan';
import { updateProject, updateTask } from '../lib/queries';
import { useThemeColors } from '../lib/theme';
import type { Project, Task } from '../lib/types';
import { useSession } from '../lib/useSession';

export function TaskProjectPlan({ task, project, onChanged }: { task: Task; project: Project | undefined; onChanged: () => void }) {
  const db = useSQLiteContext();
  const router = useRouter();
  const c = useThemeColors();
  const { session } = useSession();
  const userId = session?.user.id;
  const [phases, setPhases] = useState<ProjectPhase[]>([]);
  const [picking, setPicking] = useState(false);
  const managed = isManaged(project) && !isMeeting(task);

  useEffect(() => {
    if (!managed || !userId) return;
    loadPhases(userId).then((list) => setPhases(list.filter((p) => p.project_id === project!.id)));
  }, [managed, userId, project]);

  if (!managed || !project) return null;
  const phase = phases.find((p) => p.id === task.phase_id);
  const isNext = project.next_action_task_id === task.id;
  const open = task.status === 'not_started' || task.status === 'in_progress';
  const text = { fontSize: 14, color: c.textSecondary, marginTop: 4 } as const;
  const chip = (on: boolean) => ({
    borderWidth: 1,
    borderColor: on ? c.accent : c.border,
    backgroundColor: on ? c.accent : 'transparent',
    borderRadius: 14,
    paddingHorizontal: 10,
    paddingVertical: 5,
  });

  async function setPhase(id: string | null) {
    await updateTask(db, task.id, { phase_id: id });
    setPicking(false);
    onChanged();
  }

  return (
    <View style={{ marginTop: 10 }}>
      <Pressable onPress={() => setPicking((v) => !v)} hitSlop={6}>
        <Text style={text}>
          {phase ? `Phase: ${phase.name}` : 'No phase'}
          <Text style={{ color: c.link }}>{picking ? '  Close' : phase ? '  Change' : '  Set phase'}</Text>
        </Text>
      </Pressable>
      {picking && (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 8 }}>
          <Pressable style={chip(!phase)} onPress={() => setPhase(null)}>
            <Text style={{ fontSize: 13, color: !phase ? '#fff' : c.text }}>None</Text>
          </Pressable>
          {phases
            .filter((p) => !p.done || p.id === task.phase_id)
            .map((p) => (
              <Pressable key={p.id} style={chip(p.id === task.phase_id)} onPress={() => setPhase(p.id)}>
                <Text style={{ fontSize: 13, color: p.id === task.phase_id ? '#fff' : c.text }}>
                  {p.name} · {p.target_date.slice(8, 10)}/{p.target_date.slice(5, 7)}
                </Text>
              </Pressable>
            ))}
          <Pressable style={chip(false)} onPress={() => router.push('/project-plans')}>
            <Text style={{ fontSize: 13, color: c.link }}>Edit phases…</Text>
          </Pressable>
        </View>
      )}
      {(open || isNext) && (
        <Pressable
          hitSlop={6}
          onPress={async () => {
            await updateProject(db, project.id, { next_action_task_id: isNext ? null : task.id });
            onChanged();
          }}
        >
          <Text style={text}>
            {isNext ? `★ Next action for ${project.name}` : '☆ Not the next action'}
            <Text style={{ color: c.link }}>{isNext ? '  Unset' : '  Make it the next action'}</Text>
          </Text>
        </Pressable>
      )}
    </View>
  );
}
