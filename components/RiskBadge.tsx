// Small coloured label for a phase's deadline risk (lib/projectPlan.ts).
import { Text, View } from 'react-native';
import { RISK_LABELS, type PhaseRiskLevel } from '../lib/projectPlan';

export function RiskBadge({ level, styles }: { level: PhaseRiskLevel; styles: { badge: object; badgeText: object } }) {
  const bg: Record<PhaseRiskLevel, string> = {
    done: '#05966922',
    ok: '#05966922',
    tight: '#D9770633',
    at_risk: '#DC262633',
    overdue: '#DC262633',
    no_tasks: '#64748B22',
  };
  return (
    <View style={[styles.badge, { backgroundColor: bg[level] }]}>
      <Text style={styles.badgeText}>{RISK_LABELS[level]}</Text>
    </View>
  );
}

