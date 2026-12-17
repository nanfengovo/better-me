import type { MapBucket } from '@better-me/opportunities';

export const precisionLabels = { unresolved: '无办公坐标', address: '地址级', street: '街道级', building: '楼宇级' } as const;
export type Precision = keyof typeof precisionLabels;
const order = Object.keys(precisionLabels) as Precision[];

export function officeGrades(buckets: readonly MapBucket[]) {
  const grades = new Map<string, Precision>();
  for (const { displayGrade: grade, jobIds, positionBasis } of buckets) {
    if (!grade || grade === 'city' || positionBasis === 'city-reference') continue;
    for (const id of jobIds) if (order.indexOf(grade) > order.indexOf(grades.get(id) ?? 'unresolved')) grades.set(id, grade);
  }
  return grades;
}

export function AtlasPrecisionStrip({ total, grades, selected, onSelect }: { total?: number; grades: ReadonlyMap<string, Precision>; selected?: string; onSelect: (grade: Precision) => void }) {
  const counts = { unresolved: Math.max(0, (total ?? 0) - grades.size), address: 0, street: 0, building: 0 };
  for (const grade of grades.values()) counts[grade]++;
  const denominator = Math.max(1, total ?? 0);
  return (
    <section className="atlas-precision" aria-label="办公地点定位精度">
      <header>
        <strong>定位精度</strong>
        <span aria-live="polite">{total === undefined ? '等待读取' : `${grades.size} / ${total} 岗已定位`}</span>
        {total !== undefined && total > 0 && (
          <div className="atlas-precision-meter" aria-hidden="true">
            {(['building', 'street', 'address', 'unresolved'] as const).map((grade) =>
              counts[grade] > 0 ? (
                <i
                  key={grade}
                  data-meter-grade={grade}
                  style={{ width: `${Math.max(3, (counts[grade] / denominator) * 100)}%` }}
                />
              ) : null,
            )}
          </div>
        )}
      </header>
      <div role="group" aria-label="按岗位最高定位精度筛选">
        {order.map((grade) => (
          <button
            key={grade}
            type="button"
            disabled={!counts[grade] && selected !== grade}
            aria-pressed={selected === grade}
            onClick={() => onSelect(grade)}
          >
            <i data-grade={grade} aria-hidden="true" />
            <span>{precisionLabels[grade]}</span>
            <b>{total === undefined ? '—' : counts[grade]}</b>
          </button>
        ))}
      </div>
    </section>
  );
}
