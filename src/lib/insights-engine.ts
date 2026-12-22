export interface InsightItem {
  id: string;
  category: 'Sales' | 'Target' | 'Inventory' | 'Staffing' | 'Utilities' | 'Profitability';
  type: 'Fact' | 'Estimate' | 'Projection' | 'Anomaly';
  statement: string;
  detail: string;
  severity: 'positive' | 'neutral' | 'warning' | 'critical';
}

export interface InsightInput {
  netSales: number;
  dailyTarget: number;
  breakEvenProjected: number;
  planningBreakEven: number;
  calculatedBreakEven?: number;
  lowStockItemsCount: number;
  absentStaffCount: number;
  foodCostPercent: number;
  dayElectricityConsumption: number;
}

export function generateManagementInsights(input: InsightInput): InsightItem[] {
  const insights: InsightItem[] = [];

  // 1. Target Insight
  if (input.dailyTarget > 0) {
    const diff = input.netSales - input.dailyTarget;
    const pct = Math.abs(Math.round((diff / input.dailyTarget) * 100));
    if (diff >= 0) {
      insights.push({
        id: 'tgt-ahead',
        category: 'Target',
        type: 'Fact',
        statement: `Today's sales are ${pct}% above target.`,
        detail: `₹${input.netSales.toLocaleString('en-IN')} done vs ₹${input.dailyTarget.toLocaleString('en-IN')} target.`,
        severity: 'positive',
      });
    } else {
      insights.push({
        id: 'tgt-behind',
        category: 'Target',
        type: 'Fact',
        statement: `Today's sales are ${pct}% below target.`,
        detail: `₹${Math.abs(diff).toLocaleString('en-IN')} more needed today.`,
        severity: pct > 25 ? 'warning' : 'neutral',
      });
    }
  }

  // 3. Profitability & Break-Even Insight
  const bep = input.calculatedBreakEven ?? input.planningBreakEven;
  if (bep > 0) {
    if (input.breakEvenProjected < bep) {
      insights.push({
        id: 'be-below',
        category: 'Profitability',
        type: 'Projection',
        statement: 'At this pace, monthly sales will finish below break-even.',
        detail: 'Focus on bringing in more highway and weekend guests.',
        severity: 'critical',
      });
    } else {
      const projLakhs = (input.breakEvenProjected / 100000).toFixed(1);
      insights.push({
        id: 'be-on-track',
        category: 'Profitability',
        type: 'Projection',
        statement: 'On track to beat monthly break-even.',
        detail: `Est. month-end: ₹${projLakhs}L.`,
        severity: 'positive',
      });
    }
  }

  // 4. Inventory Insight
  if (input.lowStockItemsCount > 0) {
    insights.push({
      id: 'inv-shortage',
      category: 'Inventory',
      type: 'Anomaly',
      statement: `${input.lowStockItemsCount} items are low on stock.`,
      detail: 'Order soon so the kitchen does not run out.',
      severity: 'warning',
    });
  }

  // 5. Staffing Insight
  if (input.absentStaffCount > 2) {
    insights.push({
      id: 'staff-absent',
      category: 'Staffing',
      type: 'Anomaly',
      statement: `${input.absentStaffCount} staff are absent today.`,
      detail: 'Adjust floor duty before the dinner rush.',
      severity: 'warning',
    });
  }

  return insights;
}

