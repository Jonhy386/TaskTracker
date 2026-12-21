// On a task of a managed project ("I'm managing a project here"): which
// macro-plan phase it moves forward, and whether it's the project's next action.
import { useRouter } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useEffect, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { isMeeting } from '../lib/meetings';
import { PhasePicker, phasePath } from './PhasePicker';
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

  async function setPhase(id: string | null) {
    await updateTask(db, task.id, { phase_id: id });
    setPicking(false);
    onChanged();
  }

  return (
    <View style={{ marginTop: 10 }}>
      <Pressable onPress={() => setPicking((v) => !v)} hitSlop={6}>
        <Text style={text}>
          {phase ? `Phase: ${phasePath(phases, phase.id)}` : 'No phase'}
          <Text style={{ color: c.link }}>{picking ? '  Close' : phase ? '  Change' : '  Set phase'}</Text>
        </Text>
      </Pressable>
      {picking && (
        <View style={{ marginTop: 8 }}>
          <PhasePicker phases={phases} value={task.phase_id} onPick={setPhase} allowNone />
          <Pressable hitSlop={6} onPress={() => router.push('/project-plans')} style={{ marginTop: 8 }}>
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
