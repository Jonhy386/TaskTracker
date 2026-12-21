// Task mode for one phase (Project board › Build): add and edit the phase's
// tasks the simple way: name, due date, who does it, estimate (own tasks only),
// what it waits for and a done tick. Category and notes stay on the task page.
import { useEffect, useMemo, useState } from 'react';
import { Platform, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import DateTimePicker from './DateTimePickerCompat';
import { AssigneeChip } from './OthersTasks';
import { WhoPicker } from './WhoPicker';
import { currentEstimate, estimateFields } from '../lib/estimate';
import { shortDate } from '../lib/format';
import { isOthers, waitsForIds } from '../lib/queries';
import { useThemeColors, type ThemeColors } from '../lib/theme';
import type { Task } from '../lib/types';
import { toDateKey } from '../lib/workCalendar';

const isOpen = (t: Task) => t.status === 'not_started' || t.status === 'in_progress';

type Edit = Partial<Pick<Task, 'title' | 'due_date' | 'waits_for' | 'status' | 'assignee' | 'estimate_hours' | 'revised_estimate_hours'>>;
type Panel = 'date' | 'waits' | 'who';

export function PhaseTasks(props: {
  title: string;
  tasks: Task[];
  today: string;
  onBack: () => void;
  onAdd: (title: string) => void;
  onEdit: (t: Task, f: Edit) => void;
}) {
  const c = useThemeColors();
  const styles = useMemo(() => createStyles(c), [c]);
  const [newTitle, setNewTitle] = useState('');
  const [openRow, setOpenRow] = useState<{ id: string; what: Panel } | null>(null);

  const sorted = [...props.tasks].sort(
    (a, b) =>
      Number(!isOpen(a)) - Number(!isOpen(b)) ||
      (a.due_date ?? '9999').localeCompare(b.due_date ?? '9999') ||
      a.created_at.localeCompare(b.created_at)
  );
  const byId = new Map(props.tasks.map((t) => [t.id, t]));
  const add = () => {
    const t = newTitle.trim();
    if (!t) return;
    props.onAdd(t);
    setNewTitle('');
  };
  const toggle = (id: string, what: Panel) =>
    setOpenRow((o) => (o?.id === id && o.what === what ? null : { id, what }));

  return (
    <View style={styles.box}>
      <View style={styles.head}>
        <Pressable hitSlop={10} onPress={props.onBack} accessibilityLabel="Back to phases">
          <Text style={styles.back}>‹</Text>
        </Pressable>
        <Text style={styles.headTitle} numberOfLines={2}>
          📝 {props.title}
        </Text>
      </View>

      {sorted.map((t) => {
        const open = isOpen(t);
        const waits = waitsForIds(t).filter((id) => byId.has(id));
        const late = open && !!t.due_date && t.due_date < props.today;
        const rowOpen = openRow?.id === t.id ? openRow.what : null;
        return (
          <View key={t.id} style={styles.row}>
            <View style={styles.line}>
              <Pressable
                hitSlop={8}
                onPress={() => props.onEdit(t, { status: open ? 'done' : 'not_started' })}
                style={[styles.check, !open && styles.checkOn]}
                accessibilityLabel={open ? 'Mark done' : 'Reopen'}
              >
                {!open && <Text style={styles.checkMark}>✓</Text>}
              </Pressable>
              <TitleInput styles={styles} task={t} done={!open} onSave={(title) => props.onEdit(t, { title })} />
              <Pressable hitSlop={6} onPress={() => toggle(t.id, 'date')} style={[styles.chip, rowOpen === 'date' && styles.chipOn]}>
                <Text style={[styles.chipText, late && styles.late, !t.due_date && styles.faint]}>
                  {t.due_date ? shortDate(t.due_date) : '📅'}
                </Text>
              </Pressable>
            </View>
            {open && (
              <View style={styles.sub}>
                <Pressable hitSlop={6} onPress={() => toggle(t.id, 'who')}>
                  {isOthers(t) ? (
                    <AssigneeChip name={t.assignee ?? ''} />
                  ) : (
                    <View style={[styles.chip, rowOpen === 'who' && styles.chipOn]}>
                      <Text style={styles.chipText}>🙋</Text>
                    </View>
                  )}
                </Pressable>
                {!isOthers(t) && <EstimateInput styles={styles} c={c} task={t} onSave={(h) => props.onEdit(t, estimateFields(t, h))} />}
                <Pressable hitSlop={6} onPress={() => toggle(t.id, 'waits')} style={[styles.chip, (rowOpen === 'waits' || waits.length > 0) && styles.chipOn]}>
                  <Text style={[styles.chipText, !waits.length && styles.faint]}>⛓{waits.length ? ` ${waits.length}` : ''}</Text>
                </Pressable>
                {waits.length > 0 && (
                  <Text style={styles.waitsText} numberOfLines={1}>
                    {waits.map((id) => byId.get(id)!.title).join(' · ')}
                  </Text>
                )}
              </View>
            )}
            {rowOpen === 'who' && (
              <WhoPanel styles={styles} task={t} onSave={(name) => { props.onEdit(t, { assignee: name.trim() || null }); setOpenRow(null); }} />
            )}
            {rowOpen === 'date' && (
              <View style={styles.panel}>
                <DateTimePicker
                  value={t.due_date ? new Date(t.due_date + 'T12:00:00') : new Date()}
                  mode="date"
                  display={Platform.OS === 'ios' ? 'inline' : 'default'}
                  onChange={(_e, d) => {
                    if (Platform.OS !== 'ios') setOpenRow(null);
                    if (d) props.onEdit(t, { due_date: toDateKey(d) });
                  }}
                />
                {!!t.due_date && (
                  <Pressable hitSlop={6} onPress={() => { props.onEdit(t, { due_date: null }); setOpenRow(null); }}>
                    <Text style={styles.clear}>✕ no date</Text>
                  </Pressable>
                )}
              </View>
            )}
            {rowOpen === 'waits' && (
              <View style={[styles.panel, styles.pickWrap]}>
                {sorted
                  .filter((o) => o.id !== t.id && (isOpen(o) || waits.includes(o.id)))
                  .map((o) => {
                    const on = waits.includes(o.id);
                    return (
                      <Pressable
                        key={o.id}
                        onPress={() => {
                          const next = on ? waits.filter((x) => x !== o.id) : [...waits, o.id];
                          props.onEdit(t, { waits_for: next.length ? next.join(',') : null });
                        }}
                        style={[styles.pick, on && styles.chipOn]}
                      >
                        <Text style={[styles.chipText, on && { color: c.link, fontWeight: '700' }]} numberOfLines={1}>
                          {on ? '✓ ' : ''}
                          {o.title}
                          {isOthers(o) ? ` · 👤 ${o.assignee}` : ''}
                        </Text>
                      </Pressable>
                    );
                  })}
              </View>
            )}
          </View>
        );
      })}

      <View style={[styles.row, styles.line]}>
        <Text style={styles.plus}>＋</Text>
        <TextInput
          style={styles.newInput}
          value={newTitle}
          onChangeText={setNewTitle}
          onSubmitEditing={add}
          blurOnSubmit={false}
          placeholder="New task"
          placeholderTextColor={c.textMuted}
          returnKeyType="done"
        />
        {!!newTitle.trim() && (
          <Pressable hitSlop={6} onPress={add}>
            <Text style={styles.addBtn}>Add</Text>
          </Pressable>
        )}
      </View>
    </View>
  );
}

function WhoPanel(props: { styles: ReturnType<typeof createStyles>; task: Task; onSave: (name: string) => void }) {
  const [who, setWho] = useState(props.task.assignee ?? '');
  return (
    <View style={props.styles.panel}>
      <WhoPicker value={who} onChange={setWho} />
      <Pressable hitSlop={6} onPress={() => props.onSave(who)} style={props.styles.okBtn}>
        <Text style={props.styles.okText}>✓ OK</Text>
      </Pressable>
    </View>
  );
}

function EstimateInput(props: { styles: ReturnType<typeof createStyles>; c: ThemeColors; task: Task; onSave: (h: number | null) => void }) {
  const est = currentEstimate(props.task);
  const [text, setText] = useState(est == null ? '' : String(est));
  useEffect(() => setText(est == null ? '' : String(est)), [est]);
  const save = () => {
    const raw = text.trim().replace(',', '.').replace(/h$/i, '');
    const h = raw === '' ? null : Number(raw);
    if (h !== null && (Number.isNaN(h) || h < 0)) return setText(est == null ? '' : String(est));
    if (h !== est) props.onSave(h);
  };
  return (
    <View style={[props.styles.chip, props.styles.estBox]}>
      <Text style={props.styles.chipText}>⏱</Text>
      <TextInput
        style={props.styles.estInput}
        value={text}
        onChangeText={setText}
        onBlur={save}
        onSubmitEditing={save}
        keyboardType="decimal-pad"
        placeholder="–"
        placeholderTextColor={props.c.textMuted}
        selectTextOnFocus
      />
      <Text style={[props.styles.chipText, props.styles.faint]}>h</Text>
    </View>
  );
}

function TitleInput(props: { styles: ReturnType<typeof createStyles>; task: Task; done: boolean; onSave: (t: string) => void }) {
  const [text, setText] = useState(props.task.title);
  useEffect(() => setText(props.task.title), [props.task.title]);
  const save = () => {
    const t = text.trim();
    if (t && t !== props.task.title) props.onSave(t);
    else setText(props.task.title);
  };
  return (
    <TextInput
      style={[props.styles.title, props.done && props.styles.done]}
      value={text}
      onChangeText={setText}
      onBlur={save}
      onSubmitEditing={save}
    />
  );
}

function createStyles(c: ThemeColors) {
  return StyleSheet.create({
    box: { backgroundColor: c.surface, borderRadius: 14, borderWidth: 1, borderColor: c.border, overflow: 'hidden' },
    head: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 12, paddingVertical: 10, backgroundColor: c.surfaceAlt },
    back: { fontSize: 28, lineHeight: 30, color: c.link, paddingHorizontal: 4 },
    headTitle: { flex: 1, fontSize: 16, fontWeight: '700', color: c.text },
    row: { paddingHorizontal: 12, paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: c.border, gap: 6 },
    line: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    check: { width: 22, height: 22, borderRadius: 11, borderWidth: 2, borderColor: c.border, alignItems: 'center', justifyContent: 'center' },
    checkOn: { backgroundColor: '#16A34A', borderColor: '#16A34A' },
    checkMark: { color: '#fff', fontSize: 12, fontWeight: '800' },
    title: { flex: 1, minWidth: 0, fontSize: 15, color: c.text, paddingVertical: 4 },
    done: { color: c.textMuted, textDecorationLine: 'line-through' },
    chip: { paddingHorizontal: 8, paddingVertical: 4, borderRadius: 10, borderWidth: 1, borderColor: c.border },
    chipOn: { borderColor: c.link, backgroundColor: c.link + '18' },
    chipText: { fontSize: 12, color: c.text },
    faint: { color: c.textMuted },
    late: { color: c.danger, fontWeight: '700' },
    sub: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingLeft: 30 },
    waitsText: { flex: 1, fontSize: 12, color: c.textMuted },
    panel: { paddingLeft: 30, gap: 6 },
    pickWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
    pick: { maxWidth: '100%', paddingHorizontal: 10, paddingVertical: 6, borderRadius: 12, borderWidth: 1, borderColor: c.border },
    estBox: { flexDirection: 'row', alignItems: 'center', gap: 2, paddingVertical: 0 },
    estInput: { width: 34, fontSize: 13, color: c.text, textAlign: 'center', paddingVertical: 4 },
    okBtn: { alignSelf: 'flex-start', paddingHorizontal: 12, paddingVertical: 6, borderRadius: 12, backgroundColor: c.link },
    okText: { color: '#fff', fontWeight: '700', fontSize: 13 },
    clear: { fontSize: 13, color: c.danger },
    plus: { fontSize: 18, color: c.link, width: 22, textAlign: 'center' },
    newInput: { flex: 1, minWidth: 0, fontSize: 15, color: c.text, paddingVertical: 6 },
    addBtn: { fontSize: 15, fontWeight: '700', color: c.link },
  });
}
