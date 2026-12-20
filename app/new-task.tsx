import DateTimePicker from '../components/DateTimePickerCompat';
import { CategoryPicker, EstimateHint } from '../components/CategoryPicker';
import { WhoPicker } from '../components/WhoPicker';
import { EMPTY_MEETING, MeetingFields, meetingFieldsOrError, type MeetingDraft } from '../components/MeetingFields';
import { PhasePicker, phasePath } from '../components/PhasePicker';
import { Picker } from '@react-native-picker/picker';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useEffect, useMemo, useState } from 'react';
import {
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { showAlert } from '../lib/alert';
import { formatDateDMY, parseHours } from '../lib/format';
import { dueDateAllowed } from '../lib/meetings';
import { isManaged, loadPhases, type ProjectPhase } from '../lib/projectPlan';
import { useSession } from '../lib/useSession';
import { createTask, deleteIdea, listProjects, updateProject, updateTask } from '../lib/queries';
import { useThemeColors, type ThemeColors } from '../lib/theme';
import type { Project } from '../lib/types';

export default function NewTaskScreen() {
  const db = useSQLiteContext();
  const router = useRouter();
  const c = useThemeColors();
  const styles = useMemo(() => createStyles(c), [c]);
  const { prefillTitle, prefillDescription, prefillProjectId, ideaId, nextAction, phaseId } = useLocalSearchParams<{
    prefillTitle?: string;
    prefillDescription?: string;
    prefillProjectId?: string;
    ideaId?: string;
    /** '1': the new task becomes its project's next action (Project plans / Friday review). */
    nextAction?: string;
    /** Link the new task to this phase (Project plans), if it stays in the phase's project. */
    phaseId?: string;
  }>();
  const [projects, setProjects] = useState<Project[]>([]);
  const [title, setTitle] = useState(prefillTitle ? decodeURIComponent(prefillTitle) : '');
  const [description, setDescription] = useState(
    prefillDescription ? decodeURIComponent(prefillDescription) : ''
  );
  const [projectId, setProjectId] = useState<string | null>(prefillProjectId || null);
  const [dueDate, setDueDate] = useState<Date | null>(null);
  const [estimate, setEstimate] = useState('');
  const [category, setCategory] = useState<string | null>(null);
  // Someone else does it: a reminder only (no estimate or category).
  const [assignee, setAssignee] = useState('');
  const [meeting, setMeeting] = useState<MeetingDraft>(EMPTY_MEETING);
  const [showDatePicker, setShowDatePicker] = useState(false);
  const [saving, setSaving] = useState(false);
  // Managed projects: the phase the new task goes into (two-tap phase › site picker).
  const { session } = useSession();
  const [allPhases, setAllPhases] = useState<ProjectPhase[]>([]);
  const [phase, setPhase] = useState<string | null>(phaseId ?? null);
  const [pickingPhase, setPickingPhase] = useState(false);
  const project = projects.find((p) => p.id === projectId);
  const projectPhases = allPhases.filter((p) => p.project_id === projectId);
  useEffect(() => {
    if (session?.user.id) loadPhases(session.user.id).then(setAllPhases);
  }, [session?.user.id]);

  useEffect(() => {
    listProjects(db, false).then((rows) => {
      setProjects(rows);
      // Default to a work project: the app is mainly for work.
      if (!projectId && rows.length > 0) setProjectId((rows.find((p) => p.kind === 'work') ?? rows[0]).id);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [db]);

  async function handleSave() {
    if (!title.trim()) {
      showAlert('Title required', 'Please enter a task title.');
      return;
    }
    if (!projectId) {
      showAlert('Project required', 'Please select a project.');
      return;
    }
    const meetingResult = meetingFieldsOrError(meeting, !!dueDate);
    if ('error' in meetingResult) {
      showAlert('Meeting', meetingResult.error);
      return;
    }
    const estimateHours = meeting.type === 'meeting' ? null : parseHours(estimate);
    if (estimateHours === undefined) {
      showAlert('Invalid estimate', 'Enter hours as a number, e.g. 1.5');
      return;
    }
    setSaving(true);
    try {
      const who = meeting.type === 'meeting' ? null : assignee.trim() || null;
      const created = await createTask(db, {
        ...meetingResult.fields,
        estimate_hours: who ? null : estimateHours,
        category: who || meeting.type === 'meeting' || projects.find((p) => p.id === projectId)?.kind === 'personal' ? null : category,
        assignee: who,
        title: title.trim(),
        description: description.trim() || null,
        project_id: projectId,
        due_date: dueDate ? toDateString(dueDate) : null,
      });
      if (ideaId) {
        await deleteIdea(db, ideaId);
      }
      if (nextAction === '1' && meeting.type !== 'meeting' && !who) {
        await updateProject(db, created.project_id, { next_action_task_id: created.id });
      }
      if (phase && meeting.type !== 'meeting' && projectPhases.some((p) => p.id === phase)) {
        await updateTask(db, created.id, { phase_id: phase });
      }
      router.back();
    } finally {
      setSaving(false);
    }
  }

  return (
    <KeyboardAvoidingView
      style={styles.flex}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      keyboardVerticalOffset={Platform.OS === 'ios' ? 90 : 0}
    >
      <ScrollView
        style={styles.container}
        contentContainerStyle={styles.scrollContent}
        keyboardShouldPersistTaps="handled"
      >
      <Text style={styles.label}>Title</Text>
      <TextInput
        style={styles.input}
        value={title}
        onChangeText={setTitle}
        placeholder="Review the OEE report"
        placeholderTextColor={c.textMuted}
        autoFocus
      />

      <Text style={styles.label}>Description</Text>
      <TextInput
        style={[styles.input, styles.multiline]}
        value={description}
        onChangeText={setDescription}
        placeholder="Optional details"
        placeholderTextColor={c.textMuted}
        multiline
      />

      <Text style={styles.label}>Project</Text>
      {projects.length === 0 ? (
        <Text style={styles.warning}>
          No open projects yet. Add one in Settings before creating a task.
        </Text>
      ) : (
        <View style={styles.pickerWrap}>
          <Picker selectedValue={projectId} onValueChange={(v) => setProjectId(v)}>
            {projects.map((p) => (
              <Picker.Item key={p.id} label={p.name} value={p.id} />
            ))}
          </Picker>
        </View>
      )}

      {isManaged(project) && meeting.type !== 'meeting' && projectPhases.length > 0 && (
        <>
          <Text style={styles.label}>Phase</Text>
          <Pressable onPress={() => setPickingPhase((v) => !v)} hitSlop={6}>
            <Text style={{ fontSize: 15, color: phase ? c.text : c.link, paddingVertical: 6 }}>
              {phase ? phasePath(projectPhases, phase) : 'Choose phase'}
              {phase ? <Text style={{ color: c.link }}>{pickingPhase ? '  Close' : '  Change'}</Text> : null}
            </Text>
          </Pressable>
          {pickingPhase && (
            <PhasePicker
              phases={projectPhases}
              value={phase}
              allowNone
              onPick={(id) => {
                setPhase(id);
                setPickingPhase(false);
              }}
            />
          )}
        </>
      )}

      <MeetingFields value={meeting} onChange={setMeeting} />

      {/* Only when adding a task into a phase from Project plans. */}
      {meeting.type === 'task' && !!phaseId && (
        <>
          <Text style={styles.label}>Who does it?</Text>
          <WhoPicker value={assignee} onChange={setAssignee} />
        </>
      )}

      {meeting.type === 'task' && !assignee.trim() && (
        <>
          {/* Categories are for work tasks only. */}
          {projects.find((p) => p.id === projectId)?.kind !== 'personal' && (
            <>
              <Text style={styles.label}>Category (optional)</Text>
              <CategoryPicker value={category} onChange={setCategory} />
            </>
          )}

          <Text style={styles.label}>Estimate (hours)</Text>
          <TextInput
            style={styles.input}
            value={estimate}
            onChangeText={setEstimate}
            placeholder="e.g. 1.5"
            placeholderTextColor={c.textMuted}
            keyboardType="decimal-pad"
          />
          <EstimateHint category={category} />
        </>
      )}

      {dueDateAllowed(
        { task_type: meeting.type, repeat_days: meeting.repeat.length ? meeting.repeat.join(',') : null },
        projects.find((p) => p.id === projectId)?.kind
      ) ? (
      <>
      <Text style={styles.label}>{meeting.type === 'meeting' ? (meeting.repeat.length ? 'First date' : 'Date') : meeting.repeat.length ? 'First due date' : 'Due date'}</Text>
      <View style={styles.dueDateRow}>
        <Pressable style={styles.dateButton} onPress={() => setShowDatePicker(true)}>
          <Text style={{ color: c.text }}>
            {dueDate ? formatDateDMY(toDateString(dueDate)) : meeting.type === 'meeting' ? 'Pick a date' : 'No due date'}
          </Text>
        </Pressable>
        {dueDate && (
          <Pressable onPress={() => setDueDate(null)} hitSlop={8}>
            <Text style={styles.clearText}>Clear</Text>
          </Pressable>
        )}
      </View>
      {showDatePicker && (
        <DateTimePicker
          value={dueDate ?? new Date()}
          mode="date"
          display={Platform.OS === 'ios' ? 'inline' : 'default'}
          onChange={(_event, selected) => {
            setShowDatePicker(Platform.OS === 'ios');
            if (selected) setDueDate(selected);
          }}
        />
      )}
      </>
      ) : (
        <Text style={styles.hint}>Personal project: no due date.</Text>
      )}

      <Pressable
        style={[styles.saveButton, saving && styles.saveButtonDisabled]}
        onPress={handleSave}
        disabled={saving || projects.length === 0}
      >
        <Text style={styles.saveButtonText}>{saving ? 'Saving…' : 'Save Task'}</Text>
      </Pressable>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

function toDateString(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function createStyles(c: ThemeColors) {
  return StyleSheet.create({
    flex: { flex: 1, backgroundColor: c.background },
    container: { flex: 1, backgroundColor: c.background },
    scrollContent: { padding: 16, paddingBottom: 40 },
    label: { fontSize: 13, fontWeight: '600', color: c.textSecondary, marginTop: 16, marginBottom: 6 },
    input: {
      borderWidth: 1,
      borderColor: c.border,
      borderRadius: 8,
      paddingHorizontal: 12,
      paddingVertical: 10,
      fontSize: 15,
      color: c.text,
    },
    multiline: { minHeight: 80, textAlignVertical: 'top' },
    pickerWrap: { borderWidth: 1, borderColor: c.border, borderRadius: 8 },
    warning: { color: c.warning, fontSize: 13 },
    hint: { fontSize: 13, color: c.textMuted, marginTop: 16 },
    dueDateRow: { flexDirection: 'row', alignItems: 'center', gap: 16 },
    dateButton: {
      borderWidth: 1,
      borderColor: c.border,
      borderRadius: 8,
      paddingHorizontal: 12,
      paddingVertical: 10,
    },
    clearText: { color: c.danger, fontSize: 13 },
    saveButton: {
      marginTop: 32,
      backgroundColor: c.accent,
      borderRadius: 10,
      paddingVertical: 14,
      alignItems: 'center',
    },
    saveButtonDisabled: { opacity: 0.5 },
    saveButtonText: { color: c.accentText, fontWeight: '600', fontSize: 16 },
  });
}
